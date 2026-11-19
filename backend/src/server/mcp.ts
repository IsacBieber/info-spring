/**
 * MCP 入口（Agent 接入第 2、3 节）。一个连接一个 McpConnection：
 * 记着“哪个场景的说明在本连接里给过”和“本会话有没有进行中的复核”（B12），其余全部转给服务。
 * 工具描述、场景说明逐字来自文档（T-71、T-72 比对）。
 */
import { statSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { RemoteCall } from "./client";
import type { DispatchResult } from "./dispatch";
import { toolInputSchema } from "./schemas";
import { SCENE_TEXT, SERVER_INSTRUCTIONS, TOOLS, type Scene } from "./tools";

/** 说明版本：说明文字改了，同一连接里也重新给一次。 */
export const GUIDE_VERSION = "v4";

/** Agent 接入第 3 节：哪个工具第一次被调用时附上哪个场景的说明。除 guide 外每个工具都有归属。 */
export function sceneOfTool(tool: string): Scene | null {
  if (tool === "guide") return null;
  if (tool === "review" || tool === "queue" || tool.startsWith("review_")) return "复核";
  if (tool === "trees" || tool === "outline" || tool === "path" || tool === "search") return "接续";
  return "工作";
}

/**
 * 说明过期提醒：程序在本进程启动之后被换过（升级后没重连），就把这句加在场景说明前面。
 * 输入都是毫秒时间戳，纯函数，便于测试。
 */
export function staleNotice(processStartedAt: number, binaryMtime: number): string | null {
  if (binaryMtime <= processStartedAt) return null;
  const started = new Date(processStartedAt).toISOString().slice(0, 16).replace("T", " ");
  return `⚠ 本进程启动于 ${started}（UTC），之后程序更新过：下面这份说明可能是旧的。重启 Agent 会话（重连 MCP）再继续。`;
}

export type Caller = (call: RemoteCall) => Promise<DispatchResult> | DispatchResult;

export interface ToolResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errors?: unknown;
  readonly guide?: { scene: Scene; text: string; first_time: boolean; version: string };
}

function hasTreeQuestion(result: unknown): boolean {
  const questions = (result as { questions?: Array<{ code?: unknown }> } | null)?.questions;
  return Array.isArray(questions) && questions.some((question) => question.code === "ASK_TREE_CHANGE");
}

export class McpConnection {
  private readonly delivered = new Map<Scene, string>();
  /** 同一个工具连续几次参数格式错：连续三次就把场景原文塞回它面前，并明确叫停。 */
  private readonly formatMisses = new Map<string, number>();
  private reviewing: string | null = null;

  constructor(private readonly call: Caller) {}

  /** 本进程启动时间：程序之后被换过（升级没重连）就提醒说明可能过期。 */
  private readonly processStartedAt = Date.now() - process.uptime() * 1000;

  private notice(): string | null {
    try {
      return staleNotice(this.processStartedAt, statSync(process.execPath).mtimeMs);
    } catch {
      return null;
    }
  }

  private withNotice(text: string): string {
    const notice = this.notice();
    return notice === null ? text : `${notice}\n\n${text}`;
  }

  private guideFor(scene: Scene): NonNullable<ToolResult["guide"]> {
    const firstTime = this.delivered.get(scene) !== GUIDE_VERSION;
    this.delivered.set(scene, GUIDE_VERSION);
    const text = this.withNotice(
      firstTime ? SCENE_TEXT[scene] : `${scene}场景的做法已在本会话给过（版本 ${GUIDE_VERSION}）；上下文里找不到就调 guide。`,
    );
    return { scene, text, first_time: firstTime, version: GUIDE_VERSION };
  }

  /** 连续三次参数格式错，说明它没照说明写：回执里明确叫停，并把对应场景的原文一起送过去。 */
  private withStopHint(name: string, failed: ToolResult): ToolResult {
    const errors = (failed.errors ?? []) as Array<{ code?: string; next?: string }>;
    if (errors[0]?.code !== "FORMAT_INVALID") {
      this.formatMisses.delete(name);
      return failed;
    }
    const misses = (this.formatMisses.get(name) ?? 0) + 1;
    this.formatMisses.set(name, misses);
    if (misses < 3) return failed;
    const scene = sceneOfTool(name) ?? "工作";
    this.delivered.set(scene, GUIDE_VERSION);
    const stop = `已经连续 ${misses} 次格式错，别再试参数了：照下面「${scene}」场景的做法走一遍，参数形状上面已经给出。`;
    const patched = errors.map((error, index) => (index === 0 ? { ...error, next: `${stop}${error.next ?? ""}` } : error));
    return { ...failed, errors: patched, guide: { scene, text: this.withNotice(SCENE_TEXT[scene]), first_time: true, version: GUIDE_VERSION } };
  }

  async callTool(name: string, input: Record<string, unknown> = {}): Promise<ToolResult> {
    if (name === "guide") {
      const scene = (input["scene"] as Scene | undefined) ?? "开始";
      this.delivered.set(scene, GUIDE_VERSION);
      return { ok: true, result: { scene, text: this.withNotice(SCENE_TEXT[scene] ?? ""), version: GUIDE_VERSION } };
    }
    if (!TOOLS.some((tool) => tool.name === name)) {
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "tool", reason: `没有这个工具：${name}`, next: "看工具列表，或调 guide" }] };
    }
    const result = await this.call({ op: name, input, session: this.reviewing });
    if (!result.ok) {
      const failed = result.result === undefined ? { ok: false as const, errors: result.errors } : { ok: false as const, result: result.result, errors: result.errors };
      return this.withStopHint(name, failed);
    }
    if (name === "review_start" || (name === "review" && input["action"] === "start")) {
      const runId = (result.result as { run?: { run_id?: unknown } } | undefined)?.run?.run_id;
      if (typeof runId === "string") this.reviewing = runId;
    }
    if (
      (name === "review_finish" || name === "review_pause" || (name === "review" && (input["action"] === "finish" || input["action"] === "pause"))) &&
      (result.result as { ok?: unknown } | undefined)?.ok === true
    ) {
      this.reviewing = null;
    }
    const scene = name === "commit" && hasTreeQuestion(result.result) ? "开始" : sceneOfTool(name);
    return scene === null ? { ok: true, result: result.result } : { ok: true, result: result.result, guide: this.guideFor(scene) };
  }
}

export function buildMcpServer(connection: McpConnection): Server {
  const server = new Server({ name: "info-spring", version: "1.0.0" }, { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: { type: "object" as const, ...toolInputSchema(tool.name) } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await connection.callTool(request.params.name, (request.params.arguments ?? {}) as Record<string, unknown>);
    return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
  });
  return server;
}

export async function startMcpServer(connection: McpConnection): Promise<void> {
  await buildMcpServer(connection).connect(new StdioServerTransport());
}
