/**
 * T-22 矩阵每格的行为见证（J1–J3）：66 格每格一个用例，测实际效果，不只比对表格。
 *
 * 一个固定的“世界”：中心记录 X 在六个方向上都有记录——
 *   父 P、子 C、被支持者 S（X 支持 S）、矛盾方 K（X 与 K 矛盾）、引用者 Q（根 Q 以 X 为现状依据），
 *   原文 s1 被 X 引用（收录新版原文那一行的“引用者”）。
 * 对每一行触发一条事件，逐个方向看那条记录：
 * - 查：被标为待复核（S4 的“最近被标查”= 这条事件的序号）；
 * - 算：不被标查，全库派生值与参考实现一致（重算对不对由参考实现裁判）；
 * - 无：关于它的派生行一条都没变，也不被标查；
 * - 问 / 并：经提交流水线触发对应的问题或拒绝（这几格的执行在写入检查）；
 * - 最后一行（评审接受改动）：同一事件带上改动编号写入，六个方向的观察结果与不带时完全相同；
 *   另测起始版本后被改过时触发“并 ②”。
 * 结构上不可能有记录的方向（新建记录没有子节点等）断言方向为空。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { Library as Store } from "../../src/engine/library";
import { VIEW_METAS as DERIVED_TABLES } from "../../src/engine/views";
import { commit } from "../../src/ops/write";
import { decide } from "../../src/ops/queue";
import { start, submit } from "../../src/ops/review";
import { computeOracle } from "../support/oracle-p";
import { computeStateOracle } from "../support/oracle-s";
import { asAgent, asUser, ctxOf, getRow, openTempStore } from "../support/helpers";

const AT = "2026-10-26T06:00:00+08:00";
const SOURCE = "苹果香蕉都好吃。今天天气不错。苹果也可以做成派。";
type Dir = "自身" | "父" | "子" | "被支持者" | "矛盾方" | "引用者";
const DIRS: readonly Dir[] = ["自身", "父", "子", "被支持者", "矛盾方", "引用者"];

function created(id: string, parent: string | null, extra: Record<string, unknown> = {}, actor = "agent:writer"): NewEvent {
  return {
    type: "record_created",
    actor,
    at: AT,
    payload: {
      record_id: id,
      title: `记录${id}`,
      purpose: `${id}的目的`,
      key_points: [{ kp_id: "k1", text: `${id}的结论` }],
      detail: `${id}的详细内容。`,
      parent_id: parent,
      source_ids: [],
      ...extra,
    } as never,
  };
}

function world(): NewEvent[] {
  return [
    { type: "source_captured", actor: "agent:writer", at: AT, payload: { source_id: "s1", kind: "会话", locator: "会话", text: SOURCE, previous_source_id: null } },
    created("P", null, { root_state: { goal: "P 的目标", progress: "P 的进展", basis: [] } }),
    created("X", "P", { key_points: [{ kp_id: "k1", text: "X 的结论", cite: { source_id: "s1", quote: "苹果香蕉都好吃" } }], source_ids: ["s1"] }),
    created("C", "X"),
    created("S", "P"),
    created("K", "P"),
    created("W", "P"),
    created("S2", "P"),
    created("K2", "P"),
    created("Q", null, { root_state: { goal: "Q 的目标", progress: "Q 的进展", basis: [{ record_id: "X", semantic_version: 1 }] } }),
    created("Q1", "Q"),
    created("T", "P"),
    created("U", "P"),
    { type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: "rel_tu", type: "支持", from: "T", to: "U", reason: "T 支持 U" } },
    { type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: "rel_xs", type: "支持", from: "X", to: "S", reason: "X 支持 S" } },
    { type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: "rel_xk", type: "矛盾", from: "X", to: "K", reason: "X 与 K 矛盾" } },
    // X 是起点（另一个模型判为一致），这样支持关系的增减会真的改变别人的依据
    { type: "judgment_recorded", actor: "agent:reviewer", at: AT, payload: { record_id: "X", content_version: 1, run_id: "r0", verdict: "一致", key_points: [], uncited: [], note: "" } },
  ];
}

/** 每个方向上要观察的记录。 */
const ROLE: Readonly<Record<Dir, string>> = { 自身: "X", 父: "P", 子: "C", 被支持者: "S", 矛盾方: "K", 引用者: "Q" };

interface Witness {
  readonly row: string;
  readonly event: NewEvent;
  /** 期望效果（问 / 并 另测）；null = 结构上不可能有记录，断言方向为空。 */
  readonly expect: Readonly<Record<Dir, "算" | "查" | "无" | null>>;
  /** 方向上实际要看的记录（默认用 ROLE）。 */
  readonly roles?: Partial<Record<Dir, readonly string[]>>;
}

const TEXT = (value: string): NewEvent => ({ type: "content_revised", actor: "agent:writer", at: AT, payload: { record_id: "X", aspect: "title", value } });

function witnesses(): Witness[] {
  return [
    {
      row: "source_captured",
      event: { type: "source_captured", actor: "agent:writer", at: AT, payload: { source_id: "s2", kind: "会话", locator: "新版", text: `${SOURCE}补一句。`, previous_source_id: "s1" } },
      expect: { 自身: "算", 父: null, 子: null, 被支持者: null, 矛盾方: null, 引用者: "查" },
      roles: { 自身: [], 引用者: ["X"] },
    },
    {
      row: "record_created",
      event: created("N", "P"),
      expect: { 自身: "算", 父: "算", 子: null, 被支持者: null, 矛盾方: null, 引用者: null },
      roles: { 自身: ["N"], 父: ["P"] },
    },
    { row: "content_revised", event: TEXT("X 的新标题"), expect: { 自身: "算", 父: "算", 子: "无", 被支持者: "查", 矛盾方: "查", 引用者: "查" } },
    {
      row: "record_moved",
      event: { type: "record_moved", actor: "agent:writer", at: AT, payload: { record_id: "X", new_parent_id: "Q1" } },
      // 移到另一棵树：子节点所在的树（P5）跟着重算，所以“子”是“算”（矩阵已据此修正）
      expect: { 自身: "算", 父: "算", 子: "算", 被支持者: "无", 矛盾方: "无", 引用者: "无" },
      roles: { 父: ["P", "Q1"] },
    },
    {
      row: "record_superseded",
      event: { type: "record_superseded", actor: "agent:writer", at: AT, payload: { old_id: "X", new_id: "W", children: [{ child_id: "C", to: "stay" }] } },
      // “子”是“并”（另测）；派生值上，取代事件写明了子节点去向，子节点的最近活动跟着变
      expect: { 自身: "算", 父: "算", 子: "算", 被支持者: "查", 矛盾方: "算", 引用者: "查" },
    },
    {
      row: "relation_added",
      event: { type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: "rel_new_s", type: "支持", from: "X", to: "S2", reason: "X 也支持 S2" } },
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "算", 矛盾方: "无", 引用者: "无" },
      roles: { 被支持者: ["S2"] },
    },
    {
      row: "relation_added",
      event: { type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: "rel_new_k", type: "矛盾", from: "X", to: "K2", reason: "X 也与 K2 矛盾" } },
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "无", 矛盾方: "算", 引用者: "无" },
      roles: { 矛盾方: ["K2"] },
    },
    {
      row: "relation_withdrawn",
      event: { type: "relation_withdrawn", actor: "agent:writer", at: AT, payload: { relation_id: "rel_xs", reason: "撤回支持" } },
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "查", 矛盾方: "无", 引用者: "无" },
    },
    {
      row: "relation_withdrawn",
      event: { type: "relation_withdrawn", actor: "agent:writer", at: AT, payload: { relation_id: "rel_xk", reason: "撤回矛盾" } },
      // X 不再有争议，又是起点：它支持的 S 有了依据（被支持者：算）
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "算", 矛盾方: "算", 引用者: "无" },
    },
    { row: "decision_marked", event: { type: "decision_marked", actor: "user", at: AT, payload: { record_id: "X" } }, expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "无", 矛盾方: "无", 引用者: "无" } },
    {
      row: "judgment_recorded",
      event: { type: "judgment_recorded", actor: "agent:other", at: AT, payload: { record_id: "X", content_version: 1, run_id: "r1", verdict: "有误", key_points: [], uncited: [], note: "" } },
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "查", 矛盾方: "无", 引用者: "无" },
    },
    {
      row: "judgment_recorded",
      event: { type: "judgment_recorded", actor: "agent:other", at: AT, payload: { record_id: "T", content_version: 1, run_id: "r1", verdict: "一致", key_points: [], uncited: [], note: "" } },
      // T 没有争议，判为一致后成为起点：它支持的 U 有了依据（被支持者：算，不标查）
      expect: { 自身: "算", 父: "无", 子: "无", 被支持者: "算", 矛盾方: "无", 引用者: "无" },
      roles: { 自身: ["T"], 子: [], 被支持者: ["U"], 矛盾方: [], 引用者: [] },
    },
    {
      row: "root_state_updated",
      event: { type: "root_state_updated", actor: "agent:writer", at: AT, payload: { record_id: "Q", goal: "Q 的新目标", progress: "Q 的新进展", basis: [{ record_id: "X", semantic_version: 1 }] } },
      expect: { 自身: "算", 父: null, 子: "无", 被支持者: "无", 矛盾方: "无", 引用者: "无" },
      roles: { 自身: ["Q"], 子: ["Q1"], 被支持者: ["S"], 矛盾方: ["K"], 引用者: ["X"] },
    },
  ];
}

/** 一张派生表里“关于某条记录”的列。 */
const ABOUT: Readonly<Record<string, readonly string[]>> = {
  d_p4_children: ["child_id", "parent_id"],
  d_p7_relations: ["from_id", "to_id"],
};

function rowsAbout(tables: Record<string, readonly Record<string, unknown>[]>, recordId: string): string[] {
  const result: string[] = [];
  for (const meta of DERIVED_TABLES) {
    if (meta.name === "d_s6_tree_activity") continue; // 按树记的，不是关于某条记录
    const columns = ABOUT[meta.name] ?? ["record_id"];
    for (const row of tables[meta.name] ?? []) {
      if (columns.some((column) => row[column] === recordId)) result.push(`${meta.name}:${JSON.stringify(row)}`);
    }
  }
  return result.sort();
}

function markedSeq(store: Store, recordId: string): number {
  return Number(getRow(store, "d_s4_review_todo", { record_id: recordId })?.["last_checked_seq"] ?? 0);
}

function matchesOracle(store: Store): boolean {
  const events = store.readEvents();
  const sources = store.readSources().map((source) => ({ source_id: source.source_id, text: source.text }));
  const oracle = { ...computeOracle(events, sources), ...computeStateOracle(events, sources) };
  const actual = store.dumpTables();
  const norm = (table: string, rows: readonly Record<string, unknown>[] | undefined): string =>
    JSON.stringify(
      (rows ?? [])
        .map((row) => JSON.stringify(Object.fromEntries(Object.keys(row).sort().filter((key) => !(table === "d_s3_evidence" && key === "evidence_parent")).map((key) => [key, row[key]]))))
        .sort(),
    );
  return DERIVED_TABLES.every((meta) => norm(meta.name, actual[meta.name]) === norm(meta.name, oracle[meta.name]));
}

/** 触发一条事件，返回每个方向上每条记录的观察结果。 */
function observe(event: NewEvent, roles: Partial<Record<Dir, readonly string[]>> = {}): { seq: number; oracle: boolean; seen: Record<Dir, Array<{ id: string; marked: boolean; changed: boolean }>> } {
  const { store, cleanup } = openTempStore();
  try {
    store.appendEvents(world());
    const before = store.dumpTables();
    const [seq] = store.appendEvents([event]);
    if (seq === undefined) throw new Error("没写进去");
    const after = store.dumpTables();
    const seen = {} as Record<Dir, Array<{ id: string; marked: boolean; changed: boolean }>>;
    for (const direction of DIRS) {
      const ids = roles[direction] ?? [ROLE[direction]];
      seen[direction] = ids.map((id) => ({
        id,
        marked: markedSeq(store, id) === seq,
        changed: JSON.stringify(rowsAbout(before, id)) !== JSON.stringify(rowsAbout(after, id)),
      }));
    }
    return { seq, oracle: matchesOracle(store), seen };
  } finally {
    cleanup();
  }
}

describe("T-22 矩阵 66 格的行为见证", () => {
  for (const witness of witnesses()) {
    test(`${witness.row}（${witness.event.type}）：每个方向的实际效果与矩阵一致`, () => {
      const result = observe(witness.event, witness.roles);
      expect(result.oracle).toBe(true);
      for (const direction of DIRS) {
        const expected = witness.expect[direction];
        const seen = result.seen[direction];
        const cell = `${witness.row}/${direction}`;
        if (expected === null) {
          // 结构上不可能有记录：方向为空（用例里也就不给要看的记录）
          expect({ cell, roles: witness.roles?.[direction] ?? [] }).toEqual({ cell, roles: [] });
          continue;
        }
        for (const entry of seen) {
          if (expected === "查") expect({ cell, id: entry.id, marked: entry.marked }).toEqual({ cell, id: entry.id, marked: true });
          if (expected === "算") expect({ cell, id: entry.id, marked: entry.marked }).toEqual({ cell, id: entry.id, marked: false });
          if (expected === "无") expect({ cell, id: entry.id, marked: entry.marked, changed: entry.changed }).toEqual({ cell, id: entry.id, marked: false, changed: false });
        }
      }
    });

    test(`评审接受改动 × ${witness.row}：带上改动编号写入，六个方向的效果与不带时相同`, () => {
      const plain = observe(witness.event, witness.roles);
      const accepted = observe({ ...witness.event, via: "p_witness" } as NewEvent, witness.roles);
      expect(accepted.oracle).toBe(true);
      for (const direction of DIRS) {
        expect({ direction, seen: accepted.seen[direction].map((entry) => ({ id: entry.id, marked: entry.marked, changed: entry.changed })) }).toEqual({
          direction,
          seen: plain.seen[direction].map((entry) => ({ id: entry.id, marked: entry.marked, changed: entry.changed })),
        });
      }
    });
  }
});

// ---------------------------------------------------------------------------
// “问”和“并”的格：经提交流水线（规则总表 D1–D6）
// ---------------------------------------------------------------------------

function commitWorld(): { store: Store; cleanup: () => void } {
  const opened = openTempStore();
  opened.store.appendEvents(world());
  return opened;
}

function token(store: Store, ids: readonly string[]): string {
  return store.issueToken(ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })), AT);
}

function questionCodes(store: Store, ids: readonly string[], ops: unknown[]): string[] {
  const result = commit(ctxOf(store, { entry: "cli", actor: "agent:writer", at: AT }), { token: token(store, ids), ops });
  if (result.ok) return [];
  return [...result.questions.map((question) => question.code), ...result.errors.map((item) => item.code)];
}

describe("T-22 “问”“并”的格", () => {
  test("新建记录·自身：没有父节点则问 ⓓ", () => {
    const { store, cleanup } = commitWorld();
    try {
      expect(questionCodes(store, [], [{ op: "create", parent: null, title: "新树", purpose: "开新树", key_points: [], detail: "", root_state: { goal: "目标", progress: "下一步：进展", basis: [] } }])).toEqual(["ASK_TREE_CHANGE"]);
    } finally {
      cleanup();
    }
  });

  test("修订内容·自身：Agent 覆盖你亲手改过的内容则问 ⓐ", () => {
    const { store, cleanup } = commitWorld();
    try {
      store.appendEvents([{ type: "content_revised", actor: "user", at: AT, payload: { record_id: "X", aspect: "detail", value: "你亲手写的详细内容。" } }]);
      expect(questionCodes(store, ["X"], [{ op: "revise", target: "X", aspect: "title", value: "Agent 的标题" }])).toEqual(["ASK_USER_EDITED"]);
    } finally {
      cleanup();
    }
  });

  test("移动·自身：根移到别处下、或移成没有父节点则问 ⓓ", () => {
    const { store, cleanup } = commitWorld();
    try {
      expect(questionCodes(store, ["Q", "P"], [{ op: "move", target: "Q", parent: "P" }])).toEqual(["ASK_TREE_CHANGE"]);
      expect(questionCodes(store, ["S"], [{ op: "move", target: "S", parent: null }])).toEqual(["ASK_TREE_CHANGE"]);
    } finally {
      cleanup();
    }
  });

  test("取代·自身：被取代的是你的决定则问 ⓑ；取代·子：没写明子节点去向则并 ①", () => {
    const { store, cleanup } = commitWorld();
    try {
      expect(questionCodes(store, ["X", "W"], [{ op: "supersede", old: "X", new: "W", children: [] }])).toEqual(["SUPERSEDE_CHILDREN_UNRESOLVED"]);
      store.appendEvents([{ type: "decision_marked", actor: "user", at: AT, payload: { record_id: "X" } }]);
      expect(questionCodes(store, ["X", "W", "C"], [{ op: "supersede", old: "X", new: "W", children: [{ child: "C", to: "stay" }] }])).toEqual(["ASK_USER_DECISION"]);
    } finally {
      cleanup();
    }
  });

  test("增加关系·矛盾方：双方都是你确认过的记录则问 ⓒ", () => {
    const { store, cleanup } = commitWorld();
    try {
      store.appendEvents([
        { type: "decision_marked", actor: "user", at: AT, payload: { record_id: "S" } },
        { type: "decision_marked", actor: "user", at: AT, payload: { record_id: "S2" } },
      ]);
      const ops = [{ op: "relate", type: "矛盾", from: "S", to: "S2", reason: "冲突", cite: { source: "s1", quote: "今天天气不错" } }];
      expect(questionCodes(store, ["S", "S2"], ops)).toEqual(["ASK_CONFIRMED_CONFLICT"]);
    } finally {
      cleanup();
    }
  });

  test("标记决定·自身：Agent 取消你的决定标记则问 ⓑ", () => {
    const { store, cleanup } = commitWorld();
    try {
      store.appendEvents([{ type: "decision_marked", actor: "user", at: AT, payload: { record_id: "X" } }]);
      expect(questionCodes(store, ["X"], [{ op: "unmark_decision", record: "X" }])).toEqual(["ASK_USER_DECISION"]);
    } finally {
      cleanup();
    }
  });

  test("更新根的现状·自身：Agent 覆盖你写的目标或进展则问 ⓐ", () => {
    const { store, cleanup } = commitWorld();
    try {
      store.appendEvents([{ type: "root_state_updated", actor: "user", at: AT, payload: { record_id: "Q", goal: "你写的目标", progress: "你写的进展", basis: [] } }]);
      expect(questionCodes(store, ["Q"], [{ op: "update_root_state", record: "Q", goal: "Agent 的目标", progress: "下一步：Agent 的进展", basis: [] }])).toEqual(["ASK_USER_EDITED"]);
    } finally {
      cleanup();
    }
  });

  test("评审接受改动·自身：起始版本后被改过则并 ②（不能接受，需重新检查）", () => {
    const { store, cleanup } = commitWorld();
    try {
      const run = start(asAgent(store, "agent:reviewer"), "全库", ["可信"]);
      const runId = run.run?.run_id ?? "";
      const proposed = submit(asAgent(store, "agent:reviewer"), { run_id: runId, tokens: [token(store, ["S"])], proposals: [{ op: { op: "revise", target: "S", aspect: "title", value: "S 的新标题" }, summary: "改 S 的标题", reason: "更准确", cites: [{ source: "s1", quote: "今天天气不错" }] }] });
      expect(proposed.errors).toEqual([]);
      store.appendEvents([{ type: "content_revised", actor: "agent:writer", at: AT, payload: { record_id: "S", aspect: "detail", value: "S 被直接改了。" } }]);
      expect(decide(asUser(store), proposed.proposals[0] ?? "", "接受").errors.map((item) => item.code)).toEqual(["REVIEW_STALE"]);
    } finally {
      cleanup();
    }
  });
});
