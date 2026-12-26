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
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Library } from "../engine/library";
import { prepareQuery, scheduleSemanticSync, semanticStatus } from "../search/semantic";
import { wantsVectors } from "../search/query";
import type { Entry } from "../ops/context";
import { configPath, readSavedHome, readTheme, writeSavedHome, writeTheme, type Theme } from "./config";
import { dispatch, type Call, type DispatchResult } from "./dispatch";
import { checkHome, listDirs, makeDir } from "./fs-browse";
import { hasWeb, webFile } from "./web-files";
import { SearchInputSchema } from "./schemas";

/** 参数错误仍由 dispatch 统一报告。无效查询、原句、关键词和明确的标识符都不阻塞编码队列。 */
async function prepareSearch(library: Library, input: unknown) {
  const parsed = SearchInputSchema.safeParse(input);
  if (parsed.success && wantsVectors(parsed.data.query, parsed.data.mode)) await prepareQuery(library, parsed.data.query);
}

export interface ServiceInfo {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
}

export function lockPath(home: string): string {
  return join(home, "service.lock");
}

/** 进程还在不在（Windows 上要几秒，只在起服务时用）。 */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 读服务的锁（只读文件；服务还在不在由调用方判断：入口用健康检查，起服务时看进程）。 */
export function readServiceLock(home: string): ServiceInfo | null {
  try {
    return JSON.parse(readFileSync(lockPath(home), "utf8")) as ServiceInfo;
  } catch {
    return null; // 没有，或坏了
  }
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
  "/api/search": ({ searchParams: p }) => ({ op: "search", input: {
    query: p.get("q") ?? "",
    ...(p.has("kind") ? { kind: p.get("kind") } : {}),
    ...(p.has("mode") ? { mode: p.get("mode") } : {}),
    ...(p.has("limit") ? { limit: Number(p.get("limit")) } : {}),
  } }),
  "/api/source": (url) => ({ op: "source", input: { id: url.searchParams.get("id") ?? "" } }),
  "/api/notes": () => ({ op: "note", input: {} }),
  "/api/notes/related": (url) => ({ op: "note_related", input: { note_id: url.searchParams.get("note_id") ?? "" } }),
  "/api/queue": () => ({ op: "review_queue", input: {} }),
  "/api/timeline": () => ({ op: "timeline", input: {} }),
  "/api/snapshot": () => ({ op: "snapshot", input: {} }),
  "/api/history": (url) => ({ op: "history", input: { id: url.searchParams.get("id") ?? "" } }),
  "/api/sources": (url) => ({ op: "sources", input: { id: url.searchParams.get("id") ?? "" } }),
};

function refused(reason: string): Response {
  return Response.json({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "token", reason, next: null }] }, { status: 403 });
}

/** 请求里的 Host 是不是本机：127.0.0.1、localhost、[::1]（带不带端口都行）。 */
export function isLocalHost(host: string | null): boolean {
  if (host === null) return false;
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]";
}

/** 网页首页：把写操作要用的口令放进页面（只有本机、同源的页面拿得到）。 */
async function indexPage(file: Blob, token: string): Promise<Response> {
  const html = (await file.text()).replace("</head>", `<meta name="spring-token" content="${token}"></head>`);
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

export function startService(library: Library, home: string, options: ServiceOptions = {}): RunningService {
  const existing = readServiceLock(home);
  if (existing !== null && (existing.pid === process.pid || alive(existing.pid))) throw new Error("这个库已经有服务在运行");
  const token = crypto.randomUUID();
  const clock = options.clock ?? (() => new Date().toISOString());
  const clients = new Set<SseClient>();
  let published = library.state.seq;

  const publish = (): void => {
    for (const event of library.ledger.readEventHeaders(published)) {
      published = Math.max(published, event.seq);
      const chunk = `data: ${JSON.stringify({ seq: event.seq, type: event.type, at: event.at })}\n\n`;
      for (const client of clients) client.push(chunk);
    }
  };
  const run = (call: Omit<Call, "at">): DispatchResult => {
    const result = dispatch(library, { ...call, at: clock() });
    if (library.state.seq > published) {
      publish();
      scheduleSemanticSync(library);
    }
    // 写入被拦下（要问你、或被拒）时库里没有新事件，但首页的“最近归档”变了：也推一条让网页重取
    else if (call.op === "commit") for (const client of clients) client.push(`data: ${JSON.stringify({ type: "commit_not_written" })}\n\n`);
    return result;
  };

  const sse = (since: number): Response => {
    const encoder = new TextEncoder();
    let client: SseClient | null = null;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const self: SseClient = {
          push: (chunk) => {
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              clients.delete(self); // 浏览器已经关了这个连接
            }
          },
        };
        client = self;
        client.push(": connected\n\n");
        for (const event of library.ledger.readEventHeaders(since)) client.push(`data: ${JSON.stringify(event)}\n\n`);
        clients.add(client);
      },
      cancel: () => {
        if (client !== null) clients.delete(client);
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" } });
  };

  // 推送连接上没事件时每 20 秒发一行注释，免得浏览器或中间的代理当它断了
  const heartbeat = setInterval(() => {
    for (const client of clients) client.push(": ping\n\n");
  }, 20_000);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    idleTimeout: 0, // 推送（SSE）是长连接，不能按默认的 10 秒空闲断开
    port: options.port ?? 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      // 只认本机地址：防“DNS 重绑定”——别的网站把自己的域名临时指到 127.0.0.1，借浏览器来读这里
      if (!isLocalHost(request.headers.get("host"))) return refused("只接受本机地址的访问");
      const authorized = request.headers.get("x-spring-token") === token;
      // 网页的写操作：要口令，且要同源（防止你开着的别的网页偷偷写）
      const origin = request.headers.get("origin");
      const webWrite = authorized && (origin === null || origin === url.origin);
      if (url.pathname === "/rpc" && request.method === "POST") {
        if (!authorized) return refused("口令不对");
        const body = (await request.json()) as { op?: unknown; input?: unknown; actor?: unknown; entry?: unknown; session?: unknown };
        const entry: Entry = body.entry === "cli" ? "cli" : "mcp";
        const actor = typeof body.actor === "string" && body.actor.startsWith("agent:") ? body.actor : "agent:";
        const input = (body.input as Record<string, unknown> | undefined) ?? {};
        if (body.op === "search") await prepareSearch(library, input);
        return Response.json(run({ op: String(body.op ?? ""), input, actor, entry, reviewSession: typeof body.session === "string" ? body.session : null }));
      }
      if (url.pathname === "/api/health") return Response.json({ ok: true, seq: library.state.seq, search: semanticStatus(library) });
      // 设置页：当前库位置 + 文件夹浏览（只在服务侧读盘，浏览器拿不到本机路径）
      if (url.pathname === "/api/library" && request.method === "GET") {
        return Response.json({ ok: true, result: { home, saved: readSavedHome(), config: configPath() } });
      }
      if (url.pathname === "/api/settings" && request.method === "GET") {
        return Response.json({ ok: true, result: { theme: readTheme() } });
      }
      if (url.pathname === "/api/settings/theme" && request.method === "POST") {
        if (!webWrite) return refused("口令或来源不对");
        const body = (await request.json()) as { theme?: unknown };
        const theme = body.theme;
        if (theme !== "system" && theme !== "light" && theme !== "dark") return Response.json({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "theme", reason: "只有 system / light / dark", next: null }] });
        writeTheme(theme as Theme);
        return Response.json({ ok: true, result: { theme } });
      }
      if (url.pathname === "/api/fs/dirs" && request.method === "GET") {
        return Response.json(listDirs(url.searchParams.get("path")));
      }
      if (url.pathname === "/api/fs/mkdir" && request.method === "POST") {
        if (!webWrite) return refused("口令或来源不对");
        const body = (await request.json()) as { path?: unknown };
        return Response.json(makeDir(typeof body.path === "string" ? body.path : ""));
      }
      if (url.pathname === "/api/library/home" && request.method === "POST") {
        if (!webWrite) return refused("口令或来源不对");
        const body = (await request.json()) as { path?: unknown };
        const checked = checkHome(typeof body.path === "string" ? body.path : "");
        if (!checked.ok) return Response.json(checked);
        writeSavedHome(checked.result.path);
        return Response.json({ ok: true, result: { home: checked.result.path, restart: true } });
      }
      if (url.pathname === "/api/events" && request.method === "GET") return sse(Number(url.searchParams.get("since") ?? library.state.seq));
      const read = WEB_READS[url.pathname];
      if (read !== undefined && request.method === "GET") {
        const call = read(url);
        if (call.op === "search") await prepareSearch(library, call.input);
        return Response.json(run({ ...call, actor: "user", entry: "web" }));
      }
      if (url.pathname === "/api/op" && request.method === "POST") {
        if (!webWrite) return refused("口令或来源不对");
        const body = (await request.json()) as { op?: unknown; input?: unknown };
        const result = run({ op: String(body.op ?? ""), input: (body.input as Record<string, unknown> | undefined) ?? {}, actor: "user", entry: "web" });
        return Response.json(result, { status: result.ok ? 200 : result.errors?.[0]?.code === "FORMAT_INVALID" && result.errors[0]?.at === "op" ? 403 : 200 });
      }
      if (request.method === "GET" && !url.pathname.startsWith("/api") && hasWeb(options.webRoot)) {
        const path = decodeURIComponent(url.pathname);
        const file = path === "/" || path === "/index.html" ? null : await webFile(path, options.webRoot);
        if (file !== null) return new Response(file, { headers: { "cache-control": "public, max-age=31536000, immutable" } });
        // 其余路径都给首页（页面自己按地址里的 # 切换分区）
        const index = await webFile("index.html", options.webRoot);
        if (index !== null) return indexPage(index, token);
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
      clearInterval(heartbeat);
      server.stop(true);
      clients.clear();
      rmSync(lockPath(home), { force: true });
    },
  };
}
