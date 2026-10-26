/**
 * 内存引擎 = 参考实现（J4，T-20 的引擎版）：随机合法序列，每套用一条事件，
 * P1–P9、S1–S6 全部视图都和 test/oracle 逐行比较；最后再和“从头重放一遍”的引擎比摘要（T-21）。
 */
import { describe, expect, test } from "bun:test";
import { parseEvent } from "../../../shared/schema/event-schemas";
import type { NewEvent } from "../../../shared/schema/events";
import { apply } from "../../src/engine/apply";
import { digestState } from "../../src/engine/digest";
import { createState, type LibraryState } from "../../src/engine/state";
import { renderViews } from "../../src/engine/views";
import { asStoredEvents } from "../support/scenario";
import { emptyCoverage, generate, uncovered } from "../support/generator";
import { computeOracle, type OracleSource } from "../support/oracle-p";
import { computeStateOracle } from "../support/oracle-s";

const SEEDS = Number(process.env["SPRING_SEEDS"] ?? 100);
const EVENTS = Number(process.env["SPRING_EVENTS"] ?? 200);
const TABLES = [
  "d_p1_records", "d_p2_versions", "d_p3_authors", "d_p4_children", "d_p5_roots", "d_p6_valid", "d_p7_relations", "d_p8_decisions", "d_p9_quote_ranges",
  "d_s1_contradictions", "d_s2_startpoints", "d_s3_evidence", "d_s4_review_todo", "d_s5_checked", "d_s6_activity", "d_s6_tree_activity",
];

function normalized(table: string, rows: readonly Record<string, unknown>[] | undefined): string {
  return JSON.stringify(
    (rows ?? [])
      .map((row) => JSON.stringify(Object.fromEntries(Object.keys(row).sort().filter((key) => !(table === "d_s3_evidence" && key === "evidence_parent")).map((key) => [key, row[key]]))))
      .sort(),
  );
}

function sourcesOf(events: readonly NewEvent[]): OracleSource[] {
  return events.flatMap((event) => (event.type === "source_captured" ? [{ source_id: event.payload.source_id, text: event.payload.text }] : []));
}

/** 参考实现用的原始事件不带原文全文；引擎从原文表拿全文，这里把全文放回 payload。 */
function typed(events: readonly NewEvent[]) {
  return asStoredEvents(events).map((stored, index) => {
    const original = events[index];
    const payload = original?.type === "source_captured" ? { ...stored.payload, text: original.payload.text } : stored.payload;
    return parseEvent({ ...stored, payload });
  });
}

function replay(events: ReturnType<typeof typed>): LibraryState {
  const state = createState();
  for (const event of events) apply(state, event);
  return state;
}

describe("内存引擎 = 参考实现", () => {
  test(`${SEEDS} 个种子 × ${EVENTS} 条：每条之后全部视图一致；增量与重放摘要一致；变化矩阵 66 格全覆盖`, () => {
    const coverage = emptyCoverage();
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const generated = generate(seed, EVENTS);
      for (const [cell, count] of generated.coverage) coverage.set(cell, (coverage.get(cell) ?? 0) + count);
      const stored = asStoredEvents(generated.events);
      const events = typed(generated.events);
      const sources = sourcesOf(generated.events);
      const state = createState();
      events.forEach((event, index) => {
        apply(state, event);
        const prefix = stored.slice(0, index + 1);
        const oracle = { ...computeOracle(prefix, sources), ...computeStateOracle(prefix, sources) };
        const views = renderViews(state);
        for (const table of TABLES) {
          const left = normalized(table, views[table]);
          const right = normalized(table, oracle[table]);
          if (left !== right) throw new Error(`种子 ${seed} 第 ${index + 1} 条（${event.type}）后 ${table} 不一致\n引擎：${left}\n参考：${right}`);
        }
      });
      expect(digestState(state)).toEqual(digestState(replay(events)));
    }
    expect(uncovered(coverage)).toEqual([]);
  }, 1_800_000);
});
