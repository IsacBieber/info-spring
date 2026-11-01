/** M13：MCP 工具描述与场景说明逐字比对《Agent 接入》；SDK 服务可构建。 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildMcpServer } from "../../src/server/mcp";
import { SCENE_TEXT, SCENES, TOOLS } from "../../src/server/tools";
import { mcpOf, openTempStore } from "../support/helpers";

const REPO_ROOT = join(import.meta.dir, "../../..");
const DOC = readFileSync(join(REPO_ROOT, "docs/design/2026-10-26-Agent接入.md"), "utf8");

function toolDescriptions(): Map<string, string> {
  const section = DOC.split("## 2. 工具描述")[1]?.split("## 3.")[0] ?? "";
  const result = new Map<string, string>();
  for (const line of section.split("\n")) {
    const match = /^\| `([a-z_]+)` \| (.+) \|$/.exec(line.trim());
    if (match !== null && match[1] !== undefined && match[2] !== undefined) result.set(match[1], match[2]);
  }
  return result;
}

function sceneTexts(): string[] {
  const section = DOC.split("## 4. 四份场景说明")[1]?.split("## 5.")[0] ?? "";
  return [...section.matchAll(/```\n([\s\S]*?)\n```/g)].map((match) => (match[1] ?? "").trim());
}

describe("M13 MCP SDK 与逐字文本", () => {
  test("T-71 工具描述与 Agent 接入第 2 节逐字一致（17 个）", () => {
    const expected = toolDescriptions();
    expect(TOOLS).toHaveLength(17);
    expect(expected.size).toBe(17);
    for (const tool of TOOLS) {
      expect({ name: tool.name, description: tool.description }).toEqual({
        name: tool.name,
        description: expected.get(tool.name) ?? "缺失",
      });
    }
  });

  test("T-72 场景说明与 Agent 接入第 4 节逐字一致", () => {
    const expected = sceneTexts();
    expect(expected).toHaveLength(4);
    const actual = SCENES.map((scene) => SCENE_TEXT[scene]);
    expect(actual).toEqual(expected);
  });

  test("SDK stdio 服务可构建", () => {
    const { store, cleanup } = openTempStore();
    try {
      const server = buildMcpServer(mcpOf(store));
      expect(server).toBeDefined();
    } finally {
      cleanup();
    }
  });
});
