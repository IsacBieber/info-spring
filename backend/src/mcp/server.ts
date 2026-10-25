/**
 * MCP 入口（Agent 接入第 2、3 节）：工具清单与场景说明逐字来自文档；
 * 一个连接一个 McpConnection，“这个场景的说明在本连接里给过没有”记在内存里。
 */
import type { Store } from "../store/store";
import { dispatch } from "../service/service";
import { ERRORS } from "../../../shared/schema/errors";
import { SCENE_TEXT, TOOLS, type Scene } from "./tools";

export { SCENES, SCENE_TEXT, TOOLS } from "./tools";

/** 说明版本：说明文字改了，同一连接里也重新给一次（Agent 接入第 3 节）。 */
export const GUIDE_VERSION = "v1";

function reminder(scene: Scene): string {
  return `${scene}场景的做法已在本会话给过（版本 ${GUIDE_VERSION}）；上下文里找不到就调 guide。`;
}

/** Agent 接入第 3 节：哪个工具第一次被调用时附上哪个场景的说明。 */
function sceneOfTool(tool: string): Scene | null {
  if (tool === "review_start") return "复核";
  if (tool === "prepare" || tool === "commit" || tool === "note") return "工作";
  if (tool === "trees" || tool === "path") return "接续";
  return null;
}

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
  /** B12：这个会话里有进行中的复核，就不能直接提交内容改动。 */
  private reviewing: string | null = null;
  constructor(private readonly store: Store) {}

  private guideFor(scene: Scene): NonNullable<ToolResult["guide"]> {
    const firstTime = this.delivered.get(scene) !== GUIDE_VERSION;
    this.delivered.set(scene, GUIDE_VERSION);
    return { scene, text: firstTime ? SCENE_TEXT[scene] : reminder(scene), first_time: firstTime, version: GUIDE_VERSION };
  }

  callTool(name: string, input: Record<string, unknown> = {}): ToolResult {
    const at = new Date().toISOString();
    if (name === "guide") {
      const scene = (input["scene"] as Scene | undefined) ?? "开始";
      this.delivered.set(scene, GUIDE_VERSION);
      return { ok: true, result: { scene, text: SCENE_TEXT[scene] ?? "", version: GUIDE_VERSION } };
    }
    if (!TOOLS.some((tool) => tool.name === name)) {
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "tool", reason: `没有这个工具：${name}`, next: "看工具列表，或调 guide" }] };
    }
    if (name === "commit" && this.reviewing !== null) {
      const spec = ERRORS.REVIEW_SESSION_CANNOT_COMMIT;
      return { ok: false, errors: [{ code: "REVIEW_SESSION_CANNOT_COMMIT", at: "commit", reason: spec.reason, next: spec.next, run_id: this.reviewing }] };
    }
    const result = dispatch(this.store, name, input, at, "mcp");
    if (name === "review_start" && result.ok) {
      const runId = (result.result as { run?: { run_id?: unknown } } | undefined)?.run?.run_id;
      if (typeof runId === "string") this.reviewing = runId;
    }
    if (name === "review_finish" && result.ok && (result.result as { ok?: unknown } | undefined)?.ok === true) this.reviewing = null;
    if (!result.ok) return { ok: false, errors: result.errors };
    const scene = name === "commit" && hasTreeQuestion(result.result) ? "开始" : sceneOfTool(name);
    if (scene !== null) return { ok: true, result: result.result, guide: this.guideFor(scene) };
    return { ok: true, result: result.result };
  }
}
