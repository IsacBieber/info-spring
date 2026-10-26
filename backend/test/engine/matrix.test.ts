/**
 * T-22 矩阵每格（J1、J2、J3）。
 *
 * 两部分：
 * 1. 66 格结构断言：每格的首效果与《信息分类与变化矩阵》3.3 一致（表在测试里独立抄一份，
 *    不 import src/engine/matrix，避免“实现自己验自己”）；最后一行的 6 格必须标 delegated。
 * 2. 每行至少一个见证场景：实际写入后，(a) 全库派生值与参考实现一致；
 *    (b) 该行“查”的方向按场景断言被标为待复核（S4 = 该事件 seq）。
 *    “并/问”格的执行在 M4 的写入检查（T-30）里，这里只验证矩阵标对了。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { DIRECTIONS, MATRIX_ROWS, matrixCells } from "../../src/engine/matrix";
import type { Library as Store } from "../../src/engine/library";
import { VIEW_METAS as DERIVED_TABLES } from "../../src/engine/views";
import { computeOracle } from "../support/oracle-p";
import { computeStateOracle } from "../support/oracle-s";
import { baseScenario, SOURCE_TEXT } from "../support/scenario";
import { openTempStore } from "../support/helpers";

/** 独立抄一份矩阵（顺序：自身、父、子、被支持者、矛盾方、引用者）。 */
const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  source_captured: ["算", "无", "无", "无", "无", "查"],
  record_created: ["算", "算", "无", "无", "无", "无"],
  content_revised: ["算", "算", "无", "查", "查", "查"],
  record_moved: ["算", "算", "算", "无", "无", "无"],
  record_superseded: ["算", "算", "并", "查", "算", "查"],
  relation_added: ["算", "无", "无", "算", "算", "无"],
  relation_withdrawn: ["算", "无", "无", "查", "算", "无"],
  decision_marked: ["算", "无", "无", "无", "无", "无"],
  judgment_recorded: ["算", "无", "无", "查", "无", "无"],
  root_state_updated: ["算", "无", "无", "无", "无", "无"],
  review_accept: ["delegated", "delegated", "delegated", "delegated", "delegated", "delegated"],
};

function world(): NewEvent[] {
  return [
    ...baseScenario(),
    {
      type: "record_created",
      actor: "agent:test",
      at: "2026-10-26T06:00:00+08:00",
      payload: {
        record_id: "A",
        title: "根甲",
        purpose: "根甲目的",
        key_points: [{ kp_id: "k1", text: "甲结论", cite: { source_id: "s1", quote: "苹果香蕉都好吃" } }],
        detail: "甲详细",
        parent_id: null,
        source_ids: ["s1"],
        root_state: { goal: "甲目标", progress: "甲进展", basis: [{ record_id: "r1", semantic_version: 1 }] },
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: "2026-10-26T06:00:01+08:00",
      payload: {
        record_id: "B",
        title: "乙",
        purpose: "乙目的",
        key_points: [{ kp_id: "k1", text: "乙结论" }],
        detail: "乙详细",
        parent_id: "A",
        source_ids: [],
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: "2026-10-26T06:00:02+08:00",
      payload: {
        record_id: "D",
        title: "丁",
        purpose: "丁目的",
        key_points: [{ kp_id: "k1", text: "丁结论" }],
        detail: "丁详细",
        parent_id: "A",
        source_ids: [],
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: "2026-10-26T06:00:03+08:00",
      payload: {
        record_id: "E",
        title: "戊",
        purpose: "戊目的",
        key_points: [{ kp_id: "k1", text: "戊结论" }],
        detail: "戊详细",
        parent_id: "A",
        source_ids: [],
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: "2026-10-26T06:00:04+08:00",
      payload: {
        record_id: "F",
        title: "根己",
        purpose: "根己目的",
        key_points: [{ kp_id: "k1", text: "己结论" }],
        detail: "己详细",
        parent_id: null,
        source_ids: [],
        root_state: {
          goal: "己目标",
          progress: "己进展",
          basis: [
            { record_id: "A", semantic_version: 1 },
            { record_id: "B", semantic_version: 1 },
          ],
        },
      },
    },
    {
      type: "relation_added",
      actor: "agent:test",
      at: "2026-10-26T06:00:05+08:00",
      payload: { relation_id: "rel_ab", type: "支持", from: "A", to: "B", reason: "支持甲→乙" },
    },
    {
      type: "relation_added",
      actor: "agent:test",
      at: "2026-10-26T06:00:06+08:00",
      payload: { relation_id: "rel_ad", type: "矛盾", from: "A", to: "D", reason: "矛盾甲丁" },
    },
    {
      type: "relation_added",
      actor: "agent:test",
      at: "2026-10-26T06:00:07+08:00",
      payload: { relation_id: "rel_bd", type: "支持", from: "B", to: "D", reason: "支持乙→丁" },
    },
    {
      type: "judgment_recorded",
      actor: "agent:reviewer",
      at: "2026-10-26T06:00:08+08:00",
      payload: {
        record_id: "A",
        content_version: 1,
        run_id: "run1",
        verdict: "一致",
        key_points: [],
        uncited: [],
        note: "",
      },
    },
  ];
}

interface WitnessCase {
  readonly row: string;
  readonly event: NewEvent;
  /** 该事件“查”方向应被标为待复核的记录（S4 等于该事件 seq）。 */
  readonly checked: Readonly<Record<string, readonly string[]>>;
}

function cases(): WitnessCase[] {
  return [
    {
      row: "source_captured",
      event: {
        type: "source_captured",
        actor: "agent:test",
        at: "2026-10-26T06:01:00+08:00",
        payload: { source_id: "s2", kind: "会话", locator: "新版原文", text: SOURCE_TEXT, previous_source_id: "s1" },
      },
      checked: { 引用者: ["r1", "A"] },
    },
    {
      row: "record_created",
      event: {
        type: "record_created",
        actor: "agent:test",
        at: "2026-10-26T06:01:01+08:00",
        payload: {
          record_id: "N",
          title: "新记录",
          purpose: "新目的",
          key_points: [{ kp_id: "k1", text: "新结论" }],
          detail: "新详细",
          parent_id: "A",
          source_ids: [],
        },
      },
      checked: {},
    },
    {
      row: "content_revised",
      event: {
        type: "content_revised",
        actor: "agent:test",
        at: "2026-10-26T06:01:02+08:00",
        payload: { record_id: "A", aspect: "title", value: "根甲（改）" },
      },
      checked: { 被支持者: ["B"], 矛盾方: ["D"], 引用者: ["F"] },
    },
    {
      row: "record_moved",
      event: {
        type: "record_moved",
        actor: "agent:test",
        at: "2026-10-26T06:01:03+08:00",
        payload: { record_id: "B", new_parent_id: "D" },
      },
      checked: {},
    },
    {
      row: "record_superseded",
      event: {
        type: "record_superseded",
        actor: "agent:test",
        at: "2026-10-26T06:01:04+08:00",
        payload: { old_id: "B", new_id: "E", children: [] },
      },
      checked: { 被支持者: ["D"], 引用者: ["F"] },
    },
    {
      row: "relation_added",
      event: {
        type: "relation_added",
        actor: "agent:test",
        at: "2026-10-26T06:01:05+08:00",
        payload: { relation_id: "rel_ae", type: "支持", from: "A", to: "E", reason: "支持甲→戊" },
      },
      checked: {},
    },
    {
      row: "relation_added",
      event: {
        type: "relation_added",
        actor: "agent:test",
        at: "2026-10-26T06:01:06+08:00",
        payload: { relation_id: "rel_ae2", type: "矛盾", from: "A", to: "E", reason: "矛盾甲戊" },
      },
      checked: {},
    },
    {
      row: "relation_withdrawn",
      event: {
        type: "relation_withdrawn",
        actor: "agent:test",
        at: "2026-10-26T06:01:07+08:00",
        payload: { relation_id: "rel_ab", reason: "撤回支持" },
      },
      checked: { 被支持者: ["B"] },
    },
    {
      row: "relation_withdrawn",
      event: {
        type: "relation_withdrawn",
        actor: "agent:test",
        at: "2026-10-26T06:01:08+08:00",
        payload: { relation_id: "rel_ad", reason: "撤回矛盾" },
      },
      checked: {},
    },
    {
      row: "decision_marked",
      event: {
        type: "decision_marked",
        actor: "user",
        at: "2026-10-26T06:01:09+08:00",
        payload: { record_id: "A" },
      },
      checked: {},
    },
    {
      row: "judgment_recorded",
      event: {
        type: "judgment_recorded",
        actor: "agent:reviewer",
        at: "2026-10-26T06:01:10+08:00",
        payload: {
          record_id: "A",
          content_version: 2,
          run_id: "run2",
          verdict: "有误",
          key_points: [],
          uncited: [],
          note: "",
        },
      },
      checked: { 被支持者: ["B"] },
    },
    {
      row: "root_state_updated",
      event: {
        type: "root_state_updated",
        actor: "agent:test",
        at: "2026-10-26T06:01:11+08:00",
        payload: { record_id: "A", goal: "新目标", progress: "新进展", basis: [] },
      },
      checked: {},
    },
  ];
}

function normalizedRows(rows: readonly Record<string, unknown>[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(row).sort()) sorted[key] = row[key];
      return JSON.stringify(sorted);
    })
    .sort();
}

function evidenceFlags(rows: readonly Record<string, unknown>[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => `${String(row["record_id"] ?? "")}:${String(row["has_evidence"] ?? "")}`)
    .sort();
}

function assertMatchesOracle(store: Store): void {
  const events = store.readEvents();
  const sources = store.readSources().map((source) => ({ source_id: source.source_id, text: source.text }));
  const oracle = { ...computeOracle(events, sources), ...computeStateOracle(events, sources) };
  const actual = store.dumpTables();
  for (const meta of DERIVED_TABLES) {
    if (meta.name === "d_s3_evidence") {
      expect(evidenceFlags(actual[meta.name])).toEqual(evidenceFlags(oracle[meta.name]));
      continue;
    }
    expect(normalizedRows(actual[meta.name])).toEqual(normalizedRows(oracle[meta.name]));
  }
}

describe("T-22 矩阵每格", () => {
  test("66 格：每格首效果与文档一致，最后一行的 6 格标 delegated", () => {
    const cells = matrixCells();
    expect(cells).toHaveLength(66);
    for (const cell of cells) {
      const expected = EXPECTED[cell.row]?.[DIRECTIONS.indexOf(cell.direction)];
      expect({ cell: `${cell.row}/${cell.direction}`, value: cell.spec.delegated === true ? "delegated" : (cell.spec.effects[0] ?? "无") }).toEqual({
        cell: `${cell.row}/${cell.direction}`,
        value: expected ?? "缺失",
      });
    }
    expect(Object.keys(EXPECTED).sort()).toEqual([...MATRIX_ROWS].sort());
  });

  test("每行至少一个见证场景：写入后全库派生值与参考实现一致，查的方向按场景标待复核", () => {
    for (const witness of cases()) {
      const { store, cleanup } = openTempStore();
      try {
        store.appendEvents(world());
        const seq = store.appendEvents([witness.event])[0];
        expect(seq).toBeDefined();
        assertMatchesOracle(store);
        const todoRows = store.dumpTables()["d_s4_review_todo"] ?? [];
        const marked = new Map<string, number>();
        for (const row of todoRows) marked.set(String(row["record_id"] ?? ""), Number(row["last_checked_seq"] ?? 0));
        for (const [direction, expectedRecords] of Object.entries(witness.checked)) {
          for (const recordId of expectedRecords) {
            expect({ cell: `${witness.row}/${direction}`, recordId, marked: marked.get(recordId) }).toEqual({
              cell: `${witness.row}/${direction}`,
              recordId,
              marked: seq,
            });
          }
        }
      } finally {
        cleanup();
      }
    }
  }, 60_000);
});
