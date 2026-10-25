/**
 * 常驻服务与命令分发（M9；实现方案第 6 节）。
 * - service.lock 记 pid/端口/口令；已有活着的服务就复用；
 * - 内部 HTTP 走 127.0.0.1，口令校验；写入走单写者队列（Promise 链）；
 * - CLI、MCP、网页都调同一个 dispatch（免得多处实现不一致）。
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "../store/store";
import { commit } from "../write/commit";
import { note, path, prepare, queue as queueOp, read, search, trees } from "../read/ops";
import { acceptGroup, comments, decide, undo, queue as reviewQueue, timeline } from "../review/queue";
import { checklist, finish, go, next, start, status as reviewStatus, submit } from "../review/run";

export interface ServiceInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
}

export interface DispatchResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errors?: unknown;
}

function lockPath(home: string): string {
  return join(home, "service.lock");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 读现有服务的 lock；进程已经不在了就返回 null（下次调用重新拉起）。 */
export function readServiceLock(home: string): ServiceInfo | null {
  const file = lockPath(home);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as ServiceInfo;
    if (!alive(parsed.pid)) {
      rmSync(file, { force: true });
      return null;
    }
    return parsed;
  } catch {
    rmSync(file, { force: true });
    return null;
  }
}

/**
 * 谁在写（规则总表 2.3“一版的作者”）。执行者由入口决定，绝不从请求里读：
 * - 网页是你本人：`user`；
 * - MCP 和命令行是 Agent：`agent:<模型名>`，模型名从环境变量 SPRING_MODEL 读（在 Harness 的 MCP 配置里设）。
 *   读不到就拒绝一切写入（实现方案第 6 节），免得 Agent 冒用别的名字或冒充你。
 */
export function actorForEntry(entry: string): string | null {
  if (entry === "web") return "user";
  const model = process.env["SPRING_MODEL"]?.trim();
  return model === undefined || model.length === 0 ? null : `agent:${model}`;
}

const AGENT_WRITES = new Set(["commit", "review_start", "review_submit", "review_finish"]);
/** 评审决定只能由你在网页上做：Agent 不能接受、拒绝或撤回自己提出的改动。 */
const USER_ONLY = new Set(["decide", "undo", "accept_group"]);

function noModel(): DispatchResult {
  return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "actor", reason: "没有配置模型名（环境变量 SPRING_MODEL）", next: "在 Agent 的 MCP 配置里设 SPRING_MODEL，再重试" }] };
}

/** 会改库的操作：检查和写入放在同一个“立即”事务里，多个进程（几个 Agent 会话）同时写也不会交错。 */
const WRITES = new Set([...AGENT_WRITES, ...USER_ONLY, "review_next", "review_go", "trees", "path", "read", "search", "prepare"]);

/** 同一个库的单一入口：所有调用都经过它分发（CLI/MCP/网页共用）。 */
export function dispatch(store: Store, op: string, input: Record<string, unknown>, at: string, entry: string): DispatchResult {
  if (!WRITES.has(op)) return dispatchInner(store, op, input, at, entry);
  // 读操作也会发令牌（写 tokens 表），一并串行
  let result: DispatchResult = { ok: false };
  store.db.transaction(() => {
    result = dispatchInner(store, op, input, at, entry);
  }).immediate();
  return result;
}

function dispatchInner(store: Store, op: string, input: Record<string, unknown>, at: string, entry: string): DispatchResult {
  const actor = actorForEntry(entry);
  if (AGENT_WRITES.has(op) && (actor === null || actor === "user")) {
    if (actor === "user") return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "op", reason: "网页不能改记录（操作与接口 4.3）", next: null }] };
    return noModel();
  }
  if (USER_ONLY.has(op) && entry !== "web") {
    return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "op", reason: "评审决定只能由用户在网页上做", next: "把改动留在评审队列里，告诉用户去评审页处理" }] };
  }
  try {
    switch (op) {
      case "trees":
        return { ok: true, result: trees(store, at) };
      case "path":
        return { ok: true, result: path(store, String(input["root"] ?? ""), Number(input["from"] ?? 0), Number(input["max_chars"] ?? 20_000), at) };
      case "read":
        return { ok: true, result: read(store, (input["ids"] as string[] | undefined) ?? [], at, input["include_sources"] === true) };
      case "search":
        return { ok: true, result: search(store, String(input["query"] ?? ""), at) };
      case "prepare":
        return {
          ok: true,
          result: prepare(
            store,
            {
              title: String(input["title"] ?? ""),
              purpose: String(input["purpose"] ?? ""),
              key_points: (input["key_points"] as string[] | undefined) ?? [],
            },
            at,
          ),
        };
      case "note":
        return { ok: true, result: note(store, typeof input["id"] === "string" ? input["id"] : null) };
      case "queue":
        return { ok: true, result: { proposals: reviewQueue(store).filter((view) => view.status === "待处理" || view.status === "需先接受依赖"), comments: comments(store) } };
      case "review_queue":
        return { ok: true, result: { proposals: reviewQueue(store), timeline: timeline(store) } };
      case "timeline":
        return { ok: true, result: { rows: timeline(store) } };
      case "commit":
        return { ok: true, result: commit(store, input, { entry, actor: actor ?? "agent:unknown", at }) };
      case "decide":
        return { ok: true, result: decide(store, String(input["proposal_id"] ?? ""), input["decision"] as "接受" | "拒绝" | "修改后接受" | "二选一", (input["options"] as Record<string, never> | undefined) ?? {}) };
      case "accept_group":
        return { ok: true, result: acceptGroup(store, String(input["group"] ?? "")) };
      case "undo":
        return { ok: true, result: undo(store, String(input["decision_id"] ?? ""), input["confirm"] as number[] | undefined) };
      case "review_start": {
        const scope = Array.isArray(input["scope"]) ? (input["scope"] as string[]) : "全库";
        const started = start(store, scope, actor ?? "agent:unknown");
        // F9：新一轮开始时，先交出队列里待处理的改动和你留过的意见
        const pending = reviewQueue(store).filter((view) => view.status === "待处理" || view.status === "需先接受依赖");
        return { ok: started.ok, result: { ...started, pending, comments: comments(store) } };
      }
      case "review_next":
        return { ok: true, result: next(store, String(input["run_id"] ?? ""), Number(input["budget"] ?? 20_000)) };
      case "review_go":
        return { ok: true, result: go(store, String(input["record_id"] ?? ""), String(input["run_id"] ?? "")) };
      case "review_submit": {
        const { budget, ...request } = input;
        return { ok: true, result: submit(store, request, actor ?? "agent:unknown", Number(budget ?? 20_000)) };
      }
      case "review_status":
        return { ok: true, result: reviewStatus(store, String(input["run_id"] ?? "")) };
      case "review_finish":
        return { ok: true, result: finish(store, String(input["run_id"] ?? "")) };
      case "checklist":
        return { ok: true, result: checklist(store) };
      default:
        return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "op", reason: `没有这个操作：${op}` }] };
    }
  } catch (caught) {
    return { ok: false, errors: [{ code: "INTERNAL", at: "op", reason: caught instanceof Error ? caught.message : "内部错误", next: "这是程序的问题，不是你的写法问题：把这条返回原样告诉用户，停止重试" }] };
  }
}

export interface StartedService {
  readonly info: ServiceInfo;
  readonly started: boolean;
  stop(): void;
}

/**
 * 确保服务在运行（F70/M9）：已有活着的就复用，否则在本进程起一个。
 * 写入串行：一个 Promise 链，同一时间只跑一个写操作。
 */
export function ensureService(store: Store, home: string): StartedService {
  const existing = readServiceLock(home);
  if (existing !== null) {
    return { info: existing, started: false, stop: () => undefined };
  }
  const token = crypto.randomUUID();
  let chain: Promise<unknown> = Promise.resolve();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (request.headers.get("x-spring-token") !== token) {
        return Response.json({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "token", reason: "口令不对" }] }, { status: 403 });
      }
      if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
      const payload = (await request.json()) as { op?: unknown; input?: unknown };
      const op = String(payload.op ?? "");
      const input = (payload.input as Record<string, unknown> | undefined) ?? {};
      if (op === "commit" || op === "decide" || op === "undo" || op === "accept_group" || op.startsWith("review_")) {
        const result = chain.then(() => dispatch(store, op, input, new Date().toISOString(), "cli"));
        chain = result.catch(() => undefined);
        return Response.json(await result);
      }
      return Response.json(dispatch(store, op, input, new Date().toISOString(), "cli"));
    },
  });
  const info: ServiceInfo = { pid: process.pid, port: server.port ?? 0, token };
  writeFileSync(lockPath(home), JSON.stringify(info));
  try {
    chmodSync(lockPath(home), 0o600);
  } catch {
    // Windows 上可能不支持；忽略
  }
  return {
    info,
    started: true,
    stop: () => {
      server.stop(true);
      rmSync(lockPath(home), { force: true });
    },
  };
}

export interface CliOutput {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errors?: unknown;
}

/** 命令行入口：输入输出都是 JSON，与 MCP 工具一一对应（T-74）。 */
export function runCli(store: Store, argv: readonly string[]): CliOutput {
  const [op, ...rest] = argv;
  if (op === undefined) return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "argv", reason: "缺少操作名" }] };
  let input: Record<string, unknown> = {};
  if (rest.length > 0) {
    const raw = rest.join(" ");
    try {
      input = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "argv", reason: "参数不是 JSON" }] };
    }
  }
  return dispatch(store, op, input, new Date().toISOString(), "cli");
}
