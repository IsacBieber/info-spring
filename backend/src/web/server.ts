/**
 * 网页接口与 SSE（M10；操作与接口 4、评审页对接）。
 * - 读接口走 dispatch（与 CLI/MCP 同一实现）；
 * - 写接口只开放评审决定/回滚（网页不能改记录，4.3），要带服务口令；
 * - 写入后 publish() 给 SSE 订阅者推增量，带 since 的只拉变化部分。
 */
import { join } from "node:path";
import type { Store } from "../store/store";
import { dispatch, readServiceLock } from "../service/service";

export interface WebServerInfo {
  readonly port: number;
  readonly host: string;
}

interface SseClient {
  push: (chunk: string) => void;
}

export class WebServer {
  private readonly clients = new Set<SseClient>();
  private lastPublished: number;
  private server: ReturnType<typeof Bun.serve> | null = null;

  constructor(
    private readonly store: Store,
    private readonly home: string,
    private readonly count = { since: 0 },
  ) {
    this.lastPublished = count.since;
  }

  start(port = 0): WebServerInfo {
    const service = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (request) => this.handle(request),
    });
    this.server = service;
    return { port: service.port ?? 0, host: "127.0.0.1" };
  }

  stop(): void {
    this.server?.stop(true);
    this.server = null;
    this.clients.clear();
  }

  /** 写入之后调用：把新事件推给订阅者。 */
  publish(): number {
    const events = this.store.readEvents(this.lastPublished);
    for (const event of events) {
      this.lastPublished = Math.max(this.lastPublished, event.seq);
      const chunk = `data: ${JSON.stringify({ seq: event.seq, type: event.type, at: event.at })}\n\n`;
      for (const client of this.clients) client.push(chunk);
    }
    return events.length;
  }

  /** 测试与前端用：since 之后的事件（只给变化的）。 */
  eventsSince(since: number): Array<{ seq: number; type: string; at: string }> {
    return this.store.readEvents(since).map((event) => ({ seq: event.seq, type: event.type, at: event.at }));
  }

  private token(): string {
    const lock = readServiceLock(this.home);
    return lock?.token ?? "local-dev-token";
  }

  private json(value: unknown, status = 200): Response {
    return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const at = new Date().toISOString();

    if (path === "/api/events" && request.method === "GET") {
      const since = Number(url.searchParams.get("since") ?? 0);
      return this.sse(since);
    }

    if (path.startsWith("/api/op") && request.method === "POST") {
      const header = request.headers.get("x-spring-token") ?? "";
      if (header !== this.token()) return this.json({ ok: false, errors: [{ code: "FORMAT_INVALID", reason: "口令不对" }] }, 403);
      // 来源校验（操作与接口第 6 节）：防止你开着的别的网页偷偷往库里写
      const origin = request.headers.get("origin");
      if (origin !== null && origin !== url.origin) return this.json({ ok: false, errors: [{ code: "FORMAT_INVALID", reason: "来源不对" }] }, 403);
      const payload = (await request.json()) as { op?: unknown; input?: unknown };
      const op = String(payload.op ?? "");
      // 网页不能改记录（4.3）：只允许评审决定与回滚
      if (op !== "decide" && op !== "undo" && op !== "accept_group") {
        return this.json({ ok: false, errors: [{ code: "FORMAT_INVALID", reason: "网页不能改记录" }] }, 403);
      }
      const result = dispatch(this.store, op, (payload.input as Record<string, unknown> | undefined) ?? {}, at, "web");
      if (result.ok) this.publish();
      return this.json(result);
    }

    if (path === "/api/trees") return this.json(dispatch(this.store, "trees", {}, at, "web"));
    if (path === "/api/search") {
      return this.json(dispatch(this.store, "search", { query: url.searchParams.get("q") ?? "" }, at, "web"));
    }
    if (path === "/api/path") {
      return this.json(
        dispatch(this.store, "path", {
          root: url.searchParams.get("root") ?? "",
          from: Number(url.searchParams.get("from") ?? 0),
          max_chars: Number(url.searchParams.get("max_chars") ?? 20_000),
        }, at, "web"),
      );
    }
    if (path === "/api/read") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter((id) => id.length > 0);
      return this.json(dispatch(this.store, "read", { ids }, at, "web"));
    }
    if (path === "/api/notes") return this.json(dispatch(this.store, "note", {}, at, "web"));
    // 评审页看的是全部改动（含已处理的）和复核时间线
    if (path === "/api/queue") return this.json(dispatch(this.store, "review_queue", {}, at, "web"));
    if (path === "/api/timeline") return this.json(dispatch(this.store, "timeline", {}, at, "web"));
    if (path === "/api/health") return this.json({ ok: true });

    // 静态文件：开发期从 frontend/dist 读；打包内嵌在 M12 收尾做
    if (request.method === "GET" && !path.startsWith("/api")) {
      const root = process.env["SPRING_WEB_ROOT"] ?? join(import.meta.dir, "../../../frontend/dist");
      const file = Bun.file(join(root, path === "/" ? "index.html" : path));
      if (await file.exists()) return new Response(file);
    }
    return this.json({ ok: false, errors: [{ code: "NOT_FOUND", path }] }, 404);
  }

  private sse(since: number): Response {
    const client: SseClient = { push: () => undefined };
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const encoder = new TextEncoder();
    const send = (chunk: string): void => {
      controllerRef?.enqueue(encoder.encode(chunk));
    };
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controllerRef = controller;
        client.push = send;
        send(": connected\n\n");
        this.clients.add(client);
        for (const event of this.eventsSince(since)) {
          send(`data: ${JSON.stringify(event)}\n\n`);
        }
      },
      cancel: () => {
        this.clients.delete(client);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  }
}
