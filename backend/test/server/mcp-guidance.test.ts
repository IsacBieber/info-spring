/**
 * M13：工具说明的“什么时候用、怎么用”保证。
 *
 * - T-88 每个工具的描述都必须写清“什么时候用”，并且每个工具都归属某个场景（说明会随第一次调用自动带出）；
 * - T-89 程序在进程启动后被换过时，场景说明前面要加过期提醒（升级没重连时 agent 能自己发现）。
 */
import { describe, expect, test } from "bun:test";
import { sceneOfTool, staleNotice } from "../../src/server/mcp";
import { TOOLS } from "../../src/server/tools";

/** 每个工具描述里必须出现的“什么时候用”判据（写死在这里，改描述的人必须同时想清楚何时调）。 */
const WHEN_CUE: Record<string, RegExp> = {
  trees: /新会话|之前/,
  path: /接着做|之前/,
  read: /之前/,
  search: /用户问|归档前/,
  prepare: /时，先调它/,
  note: /时用/,
  commit: /要落库时/,
  queue: /时调它/,
  review_start: /只在用户要求复核时用/,
  review_next: /调它取下一块/,
  review_go: /时调它/,
  review_submit: /查完一块就该交回/,
  review_status: /时调它/,
  review_finish: /时调它/,
  review_pause: /只在用户让你暂停时调它/,
  guide: /时调它/,
};

describe("M13 工具说明的“何时用、怎么用”", () => {
  test("T-88 每个工具的描述都写清了什么时候用", () => {
    expect(Object.keys(WHEN_CUE).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
    for (const tool of TOOLS) {
      const cue = WHEN_CUE[tool.name];
      expect({ tool: tool.name, whenSaid: cue?.test(tool.description) ?? false }).toEqual({ tool: tool.name, whenSaid: true });
    }
  });

  test("T-88b 除 guide 外每个工具都归属一个场景（第一次调用会带出怎么用）", () => {
    for (const tool of TOOLS) {
      const scene = sceneOfTool(tool.name);
      if (tool.name === "guide") expect(scene).toBeNull();
      else expect({ tool: tool.name, scene: scene ?? null }).not.toEqual({ tool: tool.name, scene: null });
    }
  });

  test("T-88c 复核入口在返回里带做法（review_start 开轮时推给 agent）", () => {
    const start = TOOLS.find((tool) => tool.name === "review_start");
    expect(start?.description).toContain("做法");
  });

  test("T-89 程序在进程启动后被更新过：说明前面加过期提醒", () => {
    const started = 1_000_000;
    expect(staleNotice(started, started - 1)).toBeNull();
    expect(staleNotice(started, started)).toBeNull();
    const notice = staleNotice(started, started + 60_000);
    expect(notice).not.toBeNull();
    expect(notice ?? "").toContain("重连 MCP");
    expect(notice ?? "").toContain("本进程启动于");
  });
});
