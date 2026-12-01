/**
 * M13：工具说明的“什么时候用、怎么用”保证。
 *
 * - T-88 每个工具的描述都必须写清“什么时候用”，并且每个工具都归属某个场景（说明会随第一次调用自动带出）；
 * - T-89 程序在进程启动后被换过时，场景说明前面要加过期提醒（升级没重连时 agent 能自己发现）。
 */
import { describe, expect, test } from "bun:test";
import { sceneOfTool, staleNotice } from "../../src/server/mcp";
import { toolInputSchema } from "../../src/server/schemas";
import { SCENE_TEXT, SERVER_INSTRUCTIONS } from "../../src/server/tools";
import { asAgent, mcpOf, openTempStore } from "../support/helpers";
import { TOOLS } from "../../src/server/tools";

/** 每个工具描述里必须出现的“什么时候用”判据（写死在这里，改描述的人必须同时想清楚何时调）。 */
const WHEN_CUE: Record<string, RegExp> = {
  trees: /新会话|之前/,
  outline: /接着做|通读/,
  read: /之前|复核中/,
  search: /用户问|归档前/,
  prepare: /时，先调它/,
  note: /时用/,
  commit: /要落库时/,
  queue: /时调它/,
  review: /只在用户要求复核时用/,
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

  test("T-88c 复核入口在返回里带做法（review action=start 开轮时推给 agent）", () => {
    const start = TOOLS.find((tool) => tool.name === "review");
    expect(start?.description).toContain("做法");
  });

  test("T-90 参数写错时，返回里直接列出这个工具认哪些字段（不用再去猜/翻源码）", async () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store);
      // 拿记录字段去猜 prepare 的参数，正是真实踩过的坑
      const wrong = await connection.callTool("prepare", { title: "x", purpose: "y", key_points: [], detail: "多余的记录字段" });
      expect(wrong.ok).toBe(false);
      const first = (wrong.errors as Array<{ code?: string; next?: string; reason?: string }> | undefined)?.[0];
      expect(first?.code).toBe("FORMAT_INVALID");
      expect(first?.next ?? "").toContain("prepare 只认这些参数：title、purpose、key_points");
      expect(first?.next ?? "").toContain("多了：detail");
      expect(first?.next ?? "").toContain("guide");
      // 少写字段也一样给出清单
      const missing = await connection.callTool("commit", { token: "x" });
      const second = (missing.errors as Array<{ next?: string }> | undefined)?.[0];
      expect(second?.next ?? "").toContain("commit 只认这些参数：");
      expect(second?.next ?? "").toContain("ops");
    } finally {
      cleanup();
    }
  });

  test("T-91 开新树的说明写清了两个工具各自的参数（别拿记录字段猜）", () => {
    const start = SCENE_TEXT["开始"];
    expect(start).toContain("参数只有 title、purpose、key_points");
    expect(start).toContain("root_state");
    expect(start).toContain("answers");
    expect(SERVER_INSTRUCTIONS).toContain("参数格式以每个工具给出的参数为准");
  });

  test("T-92 commit 的 ops 写错时，回执直接给出每种操作的形状", async () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store);
      const bad = await connection.callTool("commit", { token: "x", ops: [{ op: "create", title: "t", purpose: "p", key_points: ["字符串"], detail: "d" }] });
      expect(bad.ok).toBe(false);
      const first = (bad.errors as Array<{ next?: string }> | undefined)?.[0];
      expect(first?.next ?? "").toContain("ops 每一项按这几种形状写");
      expect(first?.next ?? "").toContain('create：{op:"create"');
      expect(first?.next ?? "").toContain("key_points:[{text");
      const src = await connection.callTool("commit", { token: "x", ops: [], sources: [{ as: "s1" }] });
      const second = (src.errors as Array<{ next?: string }> | undefined)?.[0];
      expect(second?.next ?? "").toContain("sources 每项");
    } finally {
      cleanup();
    }
  });

  test("T-93 同一个工具连续三次格式错：回执叫停，并把场景原文一起送过去", async () => {
    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store);
      const bad = { token: "x", ops: [{ op: "create", title: "t", purpose: "p", key_points: ["字符串"], detail: "d" }] };
      const first = await connection.callTool("commit", bad);
      const second = await connection.callTool("commit", bad);
      const third = await connection.callTool("commit", bad);
      const next = (third.errors as Array<{ next?: string }> | undefined)?.[0]?.next ?? "";
      expect(next).toContain("已经连续 3 次格式错");
      expect(third.guide?.text ?? "").toContain("工作场景的做法");
      // 前两次只是普通回执，不带叫停
      expect(((first.errors as Array<{ next?: string }>) ?? [])[0]?.next ?? "").not.toContain("连续");
      expect(((second.errors as Array<{ next?: string }>) ?? [])[0]?.next ?? "").not.toContain("连续");
    } finally {
      cleanup();
    }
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

  test("revise.aspect 在 schema 里写清合法格式，写错时直接报 FORMAT_INVALID 并提示正确形状（不触发 INTERNAL）", async () => {
    const commitSchema = toolInputSchema("commit") as {
      properties?: { ops?: { items?: { oneOf?: Array<{ properties?: Record<string, { pattern?: string; description?: string }> }> } } };
    };
    const reviseProps = commitSchema.properties?.ops?.items?.oneOf?.find((item) => item.properties?.["aspect"])?.properties;
    expect(reviseProps?.["aspect"]?.pattern).toContain("key_add");
    expect(reviseProps?.["aspect"]?.description).toContain("key_add");

    const { store, cleanup } = openTempStore();
    try {
      const connection = mcpOf(store);
      for (const badOp of [
        { op: "revise", target: "r1", aspect: "add_key_point", value: { text: "新增结论" } },
        { op: "revise", target: "r1", aspect: "key:", value: "改结论" },
        { op: "revise", target: "r1", aspect: "key_add", value: "把对象写成字符串" },
        { op: "revise", target: "r1", aspect: "title", value: { text: "把字符串写成对象" } },
        { op: "revise", target: "r1", aspect: "key:k1", value: null },
      ]) {
        const res = await connection.callTool("commit", { token: "x", ops: [badOp] });
        expect(res.ok).toBe(false);
        const first = (res.errors as Array<{ code?: string; next?: string }> | undefined)?.[0];
        expect(first?.code).toBe("FORMAT_INVALID");
        expect(first?.next ?? "").toContain("key_add");
      }
    } finally {
      cleanup();
    }
  });
});
