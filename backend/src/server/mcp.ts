/**
 * MCP 入口（Agent 接入第 2、3 节）。一个连接一个 McpConnection：
 * 记着“哪个场景的说明在本连接里给过”和“本会话有没有进行中的复核”（B12），其余全部转给服务。
 * 工具描述、场景说明逐字来自文档（T-71、T-72 比对）。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { RemoteCall } from "./client";
import type { DispatchResult } from "./dispatch";
import { toolInputSchema } from "./schemas";
import { SCENE_TEXT, SERVER_INSTRUCTIONS, TOOLS, type Scene } from "./tools";

/** 说明版本：说明文字改了，同一连接里也重新给一次。 */
export const GUIDE_VERSION = "v1";

/** Agent 接入第 3 节：哪个工具第一次被调用时附上哪个场景的说明。 */
function sceneOfTool(tool: string): Scene | null {
  if (tool === "review_start") return "复核";
  if (tool === "prepare" || tool === "commit" || tool === "note") return "工作";
  if (tool === "trees" || tool === "path") return "接续";
  return null;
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
  private reviewing: string | null = null;

  constructor(private readonly call: Caller) {}

  private guideFor(scene: Scene): NonNullable<ToolResult["guide"]> {
    const firstTime = this.delivered.get(scene) !== GUIDE_VERSION;
    this.delivered.set(scene, GUIDE_VERSION);
    const text = firstTime ? SCENE_TEXT[scene] : `${scene}场景的做法已在本会话给过（版本 ${GUIDE_VERSION}）；上下文里找不到就调 guide。`;
    return { scene, text, first_time: firstTime, version: GUIDE_VERSION };
  }

  async callTool(name: string, input: Record<string, unknown> = {}): Promise<ToolResult> {
    if (name === "guide") {
      const scene = (input["scene"] as Scene | undefined) ?? "开始";
      this.delivered.set(scene, GUIDE_VERSION);
      return { ok: true, result: { scene, text: SCENE_TEXT[scene] ?? "", version: GUIDE_VERSION } };
    }
    if (!TOOLS.some((tool) => tool.name === name)) {
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "tool", reason: `没有这个工具：${name}`, next: "看工具列表，或调 guide" }] };
    }
    const result = await this.call({ op: name, input, session: this.reviewing });
    if (!result.ok) return result.result === undefined ? { ok: false, errors: result.errors } : { ok: false, result: result.result, errors: result.errors };
    if (name === "review_start") {
      const runId = (result.result as { run?: { run_id?: unknown } } | undefined)?.run?.run_id;
      if (typeof runId === "string") this.reviewing = runId;
    }
    if ((name === "review_finish" || name === "review_pause") && (result.result as { ok?: unknown } | undefined)?.ok === true) this.reviewing = null;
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
