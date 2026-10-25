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
import { decide, undo, queue as reviewQueue, timeline } from "../review/queue";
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

/** 同一个库的单一入口：所有调用都经过它分发（CLI/MCP/网页共用）。 */
export function dispatch(store: Store, op: string, input: Record<string, unknown>, at: string, entry: string): DispatchResult {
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
        return { ok: true, result: { proposals: reviewQueue(store) } };
      case "timeline":
        return { ok: true, result: { rows: timeline(store) } };
      case "commit":
        return { ok: true, result: commit(store, input, { entry, actor: String(input["actor"] ?? "agent:unknown"), at }) };
      case "decide":
        return { ok: true, result: decide(store, String(input["proposal_id"] ?? ""), input["decision"] as "接受" | "拒绝" | "修改后接受" | "二选一", (input["options"] as Record<string, never> | undefined) ?? {}) };
      case "undo":
        return { ok: true, result: undo(store, String(input["decision_id"] ?? ""), input["closure"] as number[] | undefined) };
      case "review_start":
        return { ok: true, result: start(store) };
      case "review_next":
        return { ok: true, result: next(store, String(input["run_id"] ?? ""), Number(input["budget"] ?? 20_000)) };
      case "review_go":
        return { ok: true, result: go(store, String(input["record_id"] ?? "")) };
      case "review_submit":
        return {
          ok: true,
          result: submit({
            store,
            runId: String(input["run_id"] ?? ""),
            token: String(input["token"] ?? ""),
            judgments: (input["judgments"] as never[]) ?? [],
            proposals: (input["proposals"] as never[]) ?? [],
            model: String(input["model"] ?? "unknown"),
          }),
        };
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
    return { ok: false, errors: [{ code: "INTERNAL", at: "op", reason: caught instanceof Error ? caught.message : "内部错误" }] };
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
      if (op === "commit" || op === "decide" || op === "undo") {
        const result = chain.then(() => dispatch(store, op, input, new Date().toISOString(), "web"));
        chain = result.catch(() => undefined);
        return Response.json(await result);
      }
      return Response.json(dispatch(store, op, input, new Date().toISOString(), "web"));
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
