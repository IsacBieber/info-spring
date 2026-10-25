/**
 * MCP 入口（M9/M13）：工具清单与场景说明逐字来自 Agent 接入第 2、4 节；
 * 一个连接一个 McpConnection，场景说明“本连接给过没有”记在内存里。
 */
import type { Store } from "../store/store";
import { dispatch } from "../service/service";
import { SCENE_TEXT, TOOLS, type Scene } from "./tools";

export { SCENES, SCENE_TEXT, TOOLS } from "./tools";

const REMINDER = "（场景说明之前已给过；按上文做即可，需要全文再调 guide。）";

function sceneOfTool(tool: string): Scene | null {
  if (tool.startsWith("review_")) return "复核";
  if (tool === "prepare" || tool === "commit") return "工作";
  if (tool === "trees" || tool === "path") return "开始";
  return null;
}

export interface ToolResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errors?: unknown;
  readonly guide?: { scene: Scene; text: string; first_time: boolean };
}

export class McpConnection {
  private readonly delivered = new Set<Scene>();
  constructor(private readonly store: Store) {}

  callTool(name: string, input: Record<string, unknown> = {}): ToolResult {
    const at = new Date().toISOString();
    if (name === "guide") {
      const scene = (input["scene"] as Scene | undefined) ?? "开始";
      const firstTime = !this.delivered.has(scene);
      this.delivered.add(scene);
      return { ok: true, result: { scene, text: SCENE_TEXT[scene] ?? "" }, guide: { scene, text: SCENE_TEXT[scene] ?? "", first_time: firstTime } };
    }
    if (!TOOLS.some((tool) => tool.name === name)) {
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "tool", reason: `没有这个工具：${name}` }] };
    }
    const result = dispatch(this.store, name, input, at, "mcp");
    if (!result.ok) return { ok: false, errors: result.errors };
    const scene = sceneOfTool(name);
    if (scene !== null) {
      const firstTime = !this.delivered.has(scene);
      this.delivered.add(scene);
      return {
        ok: true,
        result: result.result,
        guide: { scene, text: firstTime ? SCENE_TEXT[scene] : REMINDER, first_time: firstTime },
      };
    }
    return { ok: true, result: result.result };
  }
}
