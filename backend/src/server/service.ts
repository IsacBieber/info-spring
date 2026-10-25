/**
 * 常驻服务（代码改进方案 3.1）：一个库一个进程，持有内存状态，是唯一的写者。
 *
 * - 只监听 127.0.0.1；口令在 service.lock（只有本用户可读），入口凭口令转发。
 * - /rpc：MCP 和命令行转来的调用，执行者是请求里带的 agent:<模型名>（入口从 SPRING_MODEL 读）；
 *   这里不收 user——只有网页接口（/api）代表你本人。
 * - /api：网页。读接口直接给；写接口（评审决定、笔记）要口令，且要同源（防止你开着的别的网页偷偷写）。
 * - /api/events：写入后推送新事件（SSE），带 since 的只给之后的。
 * Bun 是单线程、操作是同步的：调用天然一个接一个执行，不会交错。
 */
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Library } from "../engine/library";
import type { Entry } from "../ops/context";
import { dispatch, type Call, type DispatchResult } from "./dispatch";

export interface ServiceInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
}

export function lockPath(home: string): string {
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

/** 读现有服务的锁；进程已经不在了就清掉（下次调用重新拉起）。 */
export function readServiceLock(home: string): ServiceInfo | null {
  const file = lockPath(home);
  if (!existsSync(file)) return null;
  try {
    const info = JSON.parse(readFileSync(file, "utf8")) as ServiceInfo;
    if (alive(info.pid)) return info;
  } catch {
    // 锁文件坏了，当作没有
  }
  rmSync(file, { force: true });
  return null;
}

interface SseClient {
  push(chunk: string): void;
}

export interface RunningService {
  readonly info: ServiceInfo;
  stop(): void;
}

export interface ServiceOptions {
  readonly port?: number;
  /** 网页前端构建产物的目录（打包时内嵌，开发时读 frontend/dist）。 */
  readonly webRoot?: string;
  readonly clock?: () => string;
}

const WEB_READS: Readonly<Record<string, (url: URL) => { op: string; input: Record<string, unknown> }>> = {
  "/api/trees": () => ({ op: "trees", input: {} }),
  "/api/path": (url) => ({ op: "path", input: { root: url.searchParams.get("root") ?? "", from: Number(url.searchParams.get("from") ?? 0), max_chars: Number(url.searchParams.get("max_chars") ?? 20_000) } }),
  "/api/read": (url) => ({ op: "read", input: { ids: (url.searchParams.get("ids") ?? "").split(",").filter((id) => id.length > 0), include_sources: url.searchParams.get("sources") === "1" } }),
  "/api/search": (url) => ({ op: "search", input: { query: url.searchParams.get("q") ?? "" } }),
  "/api/notes": () => ({ op: "note", input: {} }),
  "/api/queue": () => ({ op: "review_queue", input: {} }),
  "/api/timeline": () => ({ op: "timeline", input: {} }),
};

export function startService(library: Library, home: string, options: ServiceOptions = {}): RunningService {
  if (readServiceLock(home) !== null) throw new Error("这个库已经有服务在运行");
  const token = crypto.randomUUID();
  const clock = options.clock ?? (() => new Date().toISOString());
  const clients = new Set<SseClient>();
  let published = library.state.seq;

  const publish = (): void => {
    for (const event of library.readEvents(published)) {
      published = Math.max(published, event.seq);
      const chunk = `data: ${JSON.stringify({ seq: event.seq, type: event.type, at: event.at })}\n\n`;
      for (const client of clients) client.push(chunk);
    }
  };
  const run = (call: Omit<Call, "at">): DispatchResult => {
    const result = dispatch(library, { ...call, at: clock() });
    if (library.state.seq > published) publish();
    return result;
  };

  const sse = (since: number): Response => {
    const encoder = new TextEncoder();
    let client: SseClient | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        client = { push: (chunk) => controller.enqueue(encoder.encode(chunk)) };
        client.push(": connected\n\n");
        for (const event of library.readEvents(since)) client.push(`data: ${JSON.stringify({ seq: event.seq, type: event.type, at: event.at })}\n\n`);
        clients.add(client);
      },
      cancel: () => {
        if (client !== null) clients.delete(client);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const authorized = request.headers.get("x-spring-token") === token;
      if (url.pathname === "/rpc" && request.method === "POST") {
        if (!authorized) return Response.json({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "token", reason: "口令不对", next: null }] }, { status: 403 });
        const body = (await request.json()) as { op?: unknown; input?: unknown; actor?: unknown; entry?: unknown; session?: unknown };
        const entry: Entry = body.entry === "cli" ? "cli" : "mcp";
        const actor = typeof body.actor === "string" && body.actor.startsWith("agent:") ? body.actor : "agent:";
        return Response.json(run({ op: String(body.op ?? ""), input: (body.input as Record<string, unknown> | undefined) ?? {}, actor, entry, reviewSession: typeof body.session === "string" ? body.session : null }));
      }
      if (url.pathname === "/api/health") return Response.json({ ok: true, seq: library.state.seq });
      if (url.pathname === "/api/events" && request.method === "GET") return sse(Number(url.searchParams.get("since") ?? library.state.seq));
      const read = WEB_READS[url.pathname];
      if (read !== undefined && request.method === "GET") {
        const call = read(url);
        return Response.json(run({ ...call, actor: "user", entry: "web" }));
      }
      if (url.pathname === "/api/op" && request.method === "POST") {
        const origin = request.headers.get("origin");
        if (!authorized || (origin !== null && origin !== url.origin)) return Response.json({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "token", reason: "口令或来源不对", next: null }] }, { status: 403 });
        const body = (await request.json()) as { op?: unknown; input?: unknown };
        const result = run({ op: String(body.op ?? ""), input: (body.input as Record<string, unknown> | undefined) ?? {}, actor: "user", entry: "web" });
        return Response.json(result, { status: result.ok ? 200 : result.errors?.[0]?.code === "FORMAT_INVALID" && result.errors[0]?.at === "op" ? 403 : 200 });
      }
      if (request.method === "GET" && !url.pathname.startsWith("/api") && options.webRoot !== undefined) {
        const file = Bun.file(join(options.webRoot, url.pathname === "/" ? "index.html" : url.pathname));
        if (await file.exists()) return new Response(file);
      }
      return Response.json({ ok: false, errors: [{ code: "NOT_FOUND", at: url.pathname, reason: "没有这个接口", next: null }] }, { status: 404 });
    },
  });
  const info: ServiceInfo = { pid: process.pid, port: server.port ?? 0, token };
  writeFileSync(lockPath(home), JSON.stringify(info));
  try {
    chmodSync(lockPath(home), 0o600);
  } catch {
    // Windows 上不支持 chmod，忽略
  }
  return {
    info,
    stop: () => {
      server.stop(true);
      clients.clear();
      rmSync(lockPath(home), { force: true });
    },
  };
}
