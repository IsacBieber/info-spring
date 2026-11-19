/** 终端审批 `spring inbox` 测试：只读保护（非 TTY / --json）、逐条审批、矛盾选择、--auto 闭包撤回。 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { finish, next, start, submit, type BlockResult } from "../../src/ops/review";
import { commit } from "../../src/ops/write";
import { createServiceInboxApi, runInbox, type InboxIO, type InboxQueueData } from "../../src/server/inbox";
import { startService } from "../../src/server/service";
import { asAgent, getRow, openTempStore } from "../support/helpers";

const AUTHOR = "agent:writer#w1";
const REVIEWER = "agent:reviewer";
const AT = "2026-10-29T10:00:00+08:00";
const SOURCE = "总体原则是按读写比选型。方案甲采用两级缓存。方案乙建议只保留本地内存缓存。";

function seedLibrary(): NewEvent[] {
  return [
    { type: "source_captured", actor: AUTHOR, at: AT, payload: { source_id: "s1", kind: "会话", locator: "缓存讨论", text: SOURCE, previous_source_id: null } },
    {
      type: "record_created",
      actor: AUTHOR,
      at: AT,
      payload: {
        record_id: "R",
        title: "缓存选型",
        purpose: "记录缓存方案对比",
        key_points: [{ kp_id: "k1", text: "按读写比选型", cite: { source_id: "s1", quote: "总体原则是按读写比选型" } }],
        detail: "详情。",
        parent_id: null,
        source_ids: ["s1"],
        root_state: { goal: "确定缓存架构", progress: "现状：已记录初步对比 [[R]]", basis: [] },
      },
    },
    {
      type: "record_created",
      actor: AUTHOR,
      at: AT,
      payload: {
        record_id: "A",
        title: "本地缓存方案",
        purpose: "评估本地内存缓存",
        key_points: [{ kp_id: "k1", text: "建议只保留本地内存缓存", cite: { source_id: "s1", quote: "方案乙建议只保留本地内存缓存" } }],
        detail: "本地内存缓存详情。",
        parent_id: "R",
        source_ids: ["s1"],
      },
    },
    {
      type: "record_created",
      actor: AUTHOR,
      at: AT,
      payload: {
        record_id: "B",
        title: "分级缓存方案",
        purpose: "评估两级缓存架构",
        key_points: [{ kp_id: "k1", text: "采用两级缓存", cite: { source_id: "s1", quote: "方案甲采用两级缓存" } }],
        detail: "两级缓存详情。",
        parent_id: "R",
        source_ids: ["s1"],
      },
    },
  ];
}

function makeIO(isTTY: boolean, answers: readonly (string | null)[]): { io: InboxIO; output: () => string } {
  let out = "";
  let cursor = 0;
  return {
    io: {
      isTTY,
      color: false,
      write: (text) => {
        out += text;
      },
      ask: async () => (cursor < answers.length ? (answers[cursor++] ?? null) : null),
    },
    output: () => out,
  };
}

describe("spring inbox 终端审批", () => {
  test("--json 与非 TTY 只读输出，绝不触发写入", async () => {
    const { store, dir, cleanup } = openTempStore();
    store.appendEvents(seedLibrary());
    const service = startService(store, dir, { clock: () => AT });
    try {
      const started = start(asAgent(store, REVIEWER, AT), ["R"], ["可信"]);
      const runId = started.run!.run_id;
      const first = next(asAgent(store, REVIEWER, AT), runId, 100_000) as BlockResult;
      submit(asAgent(store, REVIEWER, AT), {
        run_id: runId,
        tokens: [first.token],
        proposals: [{ op: { op: "revise", target: "A", aspect: "title", value: "本地内存缓存" }, summary: "改标题", reason: "更贴切", cites: [{ source: "s1", quote: "方案乙建议只保留本地内存缓存" }] }],
      });

      const api = createServiceInboxApi(dir);
      const jsonRun = makeIO(false, ["y"]);
      expect(await runInbox(api, jsonRun.io, { json: true })).toBe(0);
      const parsed = JSON.parse(jsonRun.output()) as { ok: boolean; pending: InboxQueueData["proposals"]; auto_applied: unknown[] };
      expect(parsed.ok).toBe(true);
      expect(parsed.pending).toHaveLength(1);
      expect(parsed.auto_applied).toHaveLength(0);

      // 非 TTY 即使传了写入答案也不会写入，只打印只读清单并给提示
      const nonTty = makeIO(false, ["y"]);
      expect(await runInbox(api, nonTty.io)).toBe(0);
      expect(nonTty.output()).toContain("待人工审批（1 条）");
      expect(nonTty.output()).toContain("当前不是交互式终端");
      expect(getRow(store, "d_p1_records", { record_id: "A" })?.["title"]).toBe("本地缓存方案");
    } finally {
      service.stop();
      cleanup();
    }
  });

  test("交互 TTY：接受(y)、带意见拒绝(n)、修改后接受(e)、矛盾项(3)、跳过(s) 与 --auto 闭包撤回", async () => {
    const { store, dir, cleanup } = openTempStore();
    store.appendEvents(seedLibrary());
    const service = startService(store, dir, { clock: () => AT });
    try {
      // 1. 好读成体系先产生 1 条自动生效（move B -> A）并完成本轮
      const orgStart = start(asAgent(store, REVIEWER, AT), ["R"], ["好读成体系"]);
      const orgRunId = orgStart.run!.run_id;
      const orgBlock = next(asAgent(store, REVIEWER, AT), orgRunId, 100_000) as BlockResult;
      const autoSub = submit(asAgent(store, REVIEWER, AT), {
        run_id: orgRunId,
        tokens: [orgBlock.token],
        seen: ["R"],
        proposals: [{ op: { op: "move", target: "B", parent: "A" }, summary: "把分级缓存挂到本地缓存下", reason: "同一分组", cites: [] }],
      });
      expect(autoSub.auto_applied).toHaveLength(1);
      expect(finish(asAgent(store, REVIEWER, AT), orgRunId).ok).toBe(true);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["parent_id"]).toBe("A");

      // 在自动生效之后写一次 B（之后 --auto 撤回会触发 UNDO_BLOCKED 闭包确认）
      const tok = store.issueToken([{ record_id: "B", semantic_version: store.semanticVersion("B") ?? 1 }], AT);
      expect(commit(asAgent(store, AUTHOR, AT), { token: tok, ops: [{ op: "revise", target: "B", aspect: "detail", value: "移动后补充的细节。" }] }).ok).toBe(true);

      // 2. 可信复核提出 4 条待审批项（1 条矛盾 + 3 条分属不同目标的普通修改）
      const credStart = start(asAgent(store, REVIEWER, AT), ["R"], ["可信"]);
      const credRunId = credStart.run!.run_id;
      const credBlock = next(asAgent(store, REVIEWER, AT), credRunId, 100_000) as BlockResult;
      const sub = submit(asAgent(store, REVIEWER, AT), {
        run_id: credRunId,
        tokens: [credBlock.token],
        proposals: [
          { op: { op: "relate", type: "矛盾", from: "A", to: "B", reason: "方案互斥", cite: { source: "s1", quote: "方案甲采用两级缓存" } }, summary: "A 与 B 方案冲突", reason: "二选一", cites: [{ source: "s1", quote: "方案甲采用两级缓存" }] },
          { op: { op: "revise", target: "A", aspect: "title", value: "纯本地缓存" }, summary: "改 A 标题", reason: "更贴切", cites: [{ source: "s1", quote: "方案乙建议只保留本地内存缓存" }] },
          { op: { op: "revise", target: "B", aspect: "purpose", value: "评估两级缓存效果" }, summary: "改 B 目的", reason: "更清晰", cites: [{ source: "s1", quote: "方案甲采用两级缓存" }] },
          { op: { op: "revise", target: "R", aspect: "title", value: "缓存方案总览" }, summary: "改 R 标题", reason: "总览更清楚", cites: [{ source: "s1", quote: "方案甲采用两级缓存" }] },
        ],
      });
      expect(sub.errors).toEqual([]);
      const api = createServiceInboxApi(dir);
      const firstPass = makeIO(true, [
        "3", // 矛盾项：两条都对，不矛盾
        "y", // 改 A 标题：接受
        "n", "保持原目的", // 改 B 目的：带意见拒绝
        "s", // 改 R 标题：先跳过
      ]);
      expect(await runInbox(api, firstPass.io)).toBe(0);
      expect(firstPass.output()).toContain("跳过 1 条");
      expect(getRow(store, "d_p1_records", { record_id: "A" })?.["title"]).toBe("纯本地缓存");
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["purpose"]).toBe("评估两级缓存架构");
      expect(getRow(store, "d_p1_records", { record_id: "R" })?.["title"]).toBe("缓存选型");

      // 第二轮把跳过的 R 用修改后接受(e)处理完
      const secondPass = makeIO(true, ["e", "缓存架构总对比"]);
      expect(await runInbox(api, secondPass.io)).toBe(0);
      expect(secondPass.output()).toContain("待人工审批的高风险改动已全部处理完");
      expect(getRow(store, "d_p1_records", { record_id: "R" })?.["title"]).toBe("缓存架构总对比");

      // 3. --auto 模式撤回自动生效的 move（遇到 UNDO_BLOCKED，答 y 一并撤回）
      const autoTty = makeIO(true, ["1", "y", "q"]);
      expect(await runInbox(api, autoTty.io, { autoMode: true })).toBe(0);
      expect(autoTty.output()).toContain("需要同时撤回");
      expect(autoTty.output()).toContain("已一并撤回");
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["parent_id"]).toBe("R");
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["detail"]).toBe("两级缓存详情。");
    } finally {
      service.stop();
      cleanup();
    }
  });

  test("交互 TTY：矛盾项选 1 保留第一条并取代另一条", async () => {
    const { store, dir, cleanup } = openTempStore();
    store.appendEvents(seedLibrary());
    const service = startService(store, dir, { clock: () => AT });
    try {
      const started = start(asAgent(store, REVIEWER, AT), ["R"], ["可信"]);
      const runId = started.run!.run_id;
      const blk = next(asAgent(store, REVIEWER, AT), runId, 100_000) as BlockResult;
      const sub = submit(asAgent(store, REVIEWER, AT), {
        run_id: runId,
        tokens: [blk.token],
        proposals: [
          { op: { op: "relate", type: "矛盾", from: "A", to: "B", reason: "方案互斥", cite: { source: "s1", quote: "方案甲采用两级缓存" } }, summary: "A 与 B 矛盾", reason: "保留其一", cites: [{ source: "s1", quote: "方案甲采用两级缓存" }] },
        ],
      });
      expect(sub.errors).toEqual([]);
      const api = createServiceInboxApi(dir);
      const tty = makeIO(true, ["1"]);
      expect(await runInbox(api, tty.io)).toBe(0);
      expect(getRow(store, "d_p6_valid", { record_id: "A" })?.["valid"]).toBe(1);
      expect(getRow(store, "d_p6_valid", { record_id: "B" })?.["valid"]).toBe(0);
    } finally {
      service.stop();
      cleanup();
    }
  });
});
