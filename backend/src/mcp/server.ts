/**
 * MCP 入口（M9；操作与接口 2、Agent 接入 2–4）。
 * 这里只放工具清单与连接内的“场景说明送达”逻辑；真正的 stdio 传输在 M9 收尾/M12 接 SDK。
 * 说明文字应逐字来自 Agent 接入第 2、4 节——当前是占位短文本，见 WORKLOG 已知项。
 */
import type { Store } from "../store/store";
import { dispatch } from "../service/service";

export interface ToolDef {
  readonly name: string;
  readonly description: string;
}

/** Agent 接入第 2 节的 15 个工具（名称固定；描述文字待逐字校对）。 */
export const TOOLS: readonly ToolDef[] = [
  { name: "trees", description: "列出所有树（根、目标、进展、最近活动）" },
  { name: "path", description: "按阅读路径读一棵树，可分页" },
  { name: "read", description: "读一条或多条记录的全文、可信状态、关系和路径" },
  { name: "search", description: "搜索记录、原文和笔记" },
  { name: "prepare", description: "写入前拿候选父节点、重复记录和未解释缩写" },
  { name: "commit", description: "提交一批操作（要么全成要么全不写）" },
  { name: "note", description: "读笔记的纯文字" },
  { name: "queue", description: "读评审队列" },
  { name: "review_start", description: "开始或继续一次整库复核" },
  { name: "review_next", description: "复核中取下一块记录" },
  { name: "review_go", description: "复核中单独看任一条记录" },
  { name: "review_submit", description: "交回判断和要提出的改动" },
  { name: "review_status", description: "复核进度" },
  { name: "review_finish", description: "结束复核" },
  { name: "guide", description: "取一份场景说明" },
];

export const SCENES = ["开始", "工作", "接续", "复核"] as const;
export type Scene = (typeof SCENES)[number];

/** 场景说明（占位；逐字原文在 docs/design/2026-10-26-Agent接入.md 第 4 节）。 */
export const SCENE_TEXT: Readonly<Record<Scene, string>> = {
  开始: "【开始场景】先读这棵树的入口，再决定挂在哪里。",
  工作: "【工作场景】写之前先 prepare，被拒后一次改完重交。",
  接续: "【接续场景】从最近的有效记录继续读，沿阅读路径往下。",
  复核: "【复核场景】按块复核，记下判断和改动，查完才能结束。",
};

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

/** 一个连接对应一个 McpConnection：场景说明“本连接给过没有”只记在内存里。 */
export class McpConnection {
  private readonly delivered = new Set<Scene>();
  constructor(private readonly store: Store) {}

  callTool(name: string, input: Record<string, unknown> = {}): ToolResult {
    const at = new Date().toISOString();
    if (name === "guide") {
      const scene = (input["scene"] as Scene | undefined) ?? "开始";
      const firstTime = !this.delivered.has(scene);
      this.delivered.add(scene);
      return { ok: true, result: { scene }, guide: { scene, text: SCENE_TEXT[scene] ?? "", first_time: firstTime } };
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
