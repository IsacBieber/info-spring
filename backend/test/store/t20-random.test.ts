/**
 * T-20 增量 = 参考实现（J4）、T-21 增量 = 批量重放，用合法事件生成器（测试方案第 5 节）。
 *
 * - 每个种子生成 EVENTS 条合法事件；每追加一条，全部 P、S 表都与参考实现逐行比较。
 * - 所有种子合起来，变化矩阵 66 格每格至少覆盖一次，否则失败（并打印覆盖报告）。
 * - 失败时用 Delta Debugging 缩到最短，连同种子写进 test/regression/，以后每次都跑。
 *
 * 种子数：每次提交默认 100（SPRING_SEEDS 可改，里程碑结束跑 1000，发布前 10000）。
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NewEvent } from "../../../shared/schema/events";
import { P_TABLES } from "../../src/domain/projections/p";
import { DERIVED_TABLES } from "../../src/store/store";
import { asStoredEvents } from "../fixtures/scenario";
import { emptyCoverage, generate, shrink, uncovered } from "../gen/generator";
import { computeOracle, type OracleSource } from "../oracle/p";
import { computeStateOracle } from "../oracle/s";
import { openTempStore } from "./helpers";

const SEEDS = Number(process.env["SPRING_SEEDS"] ?? 100);
const EVENTS = Number(process.env["SPRING_EVENTS"] ?? 200);
const REGRESSION_DIR = join(import.meta.dir, "..", "regression");

const S_TABLES = ["d_s1_contradictions", "d_s2_startpoints", "d_s3_evidence", "d_s4_review_todo", "d_s5_checked", "d_s6_activity", "d_s6_tree_activity"] as const;
const COMPARED = [...P_TABLES.map((meta) => meta.name), ...S_TABLES];

/** 行归一化：列名排序、行按内容排序。S3 的“依据父节点”是实现细节，只比“有没有依据”（4.4）。 */
function normalized(table: string, rows: readonly Record<string, unknown>[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(row).sort()) if (!(table === "d_s3_evidence" && key === "evidence_parent")) sorted[key] = row[key];
      return JSON.stringify(sorted);
    })
    .sort();
}

function sourcesOf(events: readonly NewEvent[]): OracleSource[] {
  return events.flatMap((event) => (event.type === "source_captured" ? [{ source_id: event.payload.source_id, text: event.payload.text }] : []));
}

/** 逐条追加、逐条比较；返回第一处不一致的说明，没有就是 null。 */
function firstMismatch(events: readonly NewEvent[]): string | null {
  const { store, cleanup } = openTempStore();
  try {
    const stored = asStoredEvents(events);
    const sources = sourcesOf(events);
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event === undefined) break;
      store.appendEvents([event]);
      const prefix = stored.slice(0, index + 1);
      const oracle = { ...computeOracle(prefix, sources), ...computeStateOracle(prefix, sources) };
      const actual = store.dumpTables();
      for (const table of COMPARED) {
        const left = normalized(table, actual[table]);
        const right = normalized(table, oracle[table]);
        if (JSON.stringify(left) !== JSON.stringify(right)) {
          return `第 ${index + 1} 条事件（${event.type}）后 ${table} 不一致\n库：${JSON.stringify(left)}\n参考：${JSON.stringify(right)}`;
        }
      }
    }
    return null;
  } finally {
    cleanup();
  }
}

/** 增量维护的最终状态 = 批量重放（T-21），摘要也一致。 */
function replayMismatch(events: readonly NewEvent[]): string | null {
  const { store, cleanup } = openTempStore();
  try {
    for (const event of events) store.appendEvents([event]);
    const incremental = store.dumpTables();
    const replay = store.replayTables();
    for (const meta of DERIVED_TABLES) {
      const left = normalized(meta.name, incremental[meta.name]);
      const right = normalized(meta.name, replay[meta.name]);
      if (JSON.stringify(left) !== JSON.stringify(right)) return `${meta.name} 增量与批量重放不一致`;
    }
    const digests = store.replayDigests();
    for (const meta of DERIVED_TABLES) {
      if (JSON.stringify(digests[meta.name]) !== JSON.stringify(store.scannedDigest(meta.name))) return `${meta.name} 摘要不一致`;
    }
    return null;
  } finally {
    cleanup();
  }
}

/** 失败了：缩到最短，存进回归库，抛出带种子和最短序列的错误。 */
function failWith(kind: string, seed: number, events: readonly NewEvent[], check: (events: readonly NewEvent[]) => string | null): never {
  const minimal = shrink(events, (candidate) => check(candidate) !== null);
  mkdirSync(REGRESSION_DIR, { recursive: true });
  const file = join(REGRESSION_DIR, `${kind}-seed${seed}.json`);
  writeFileSync(file, JSON.stringify({ kind, seed, events: minimal }, null, 2));
  throw new Error(`${kind} 种子 ${seed} 失败（已缩到 ${minimal.length} 条，存在 ${file}）：\n${check(minimal) ?? ""}`);
}

describe("T-20 / T-21 随机合法序列", () => {
  test(`${SEEDS} 个种子 × ${EVENTS} 条：每条之后增量 = 参考实现；最终增量 = 批量重放；66 格全覆盖`, () => {
    const total = emptyCoverage();
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const generated = generate(seed, EVENTS);
      for (const [cell, count] of generated.coverage) total.set(cell, (total.get(cell) ?? 0) + count);
      if (firstMismatch(generated.events) !== null) failWith("t20", seed, generated.events, firstMismatch);
      if (replayMismatch(generated.events) !== null) failWith("t21", seed, generated.events, replayMismatch);
    }
    const missing = uncovered(total);
    if (missing.length > 0) {
      const report = [...total.entries()].map(([cell, count]) => `${cell}: ${count}`).join("\n");
      throw new Error(`变化矩阵有格子没被覆盖：${missing.join("、")}\n覆盖报告：\n${report}`);
    }
    expect(missing).toEqual([]);
  }, 1_800_000);

  test("回归库：以前缩出来的反例全部重跑", () => {
    let files: string[] = [];
    try {
      files = readdirSync(REGRESSION_DIR).filter((name) => name.endsWith(".json"));
    } catch {
      files = [];
    }
    for (const name of files) {
      const saved = JSON.parse(readFileSync(join(REGRESSION_DIR, name), "utf8")) as { kind: string; events: NewEvent[] };
      const check = saved.kind === "t21" ? replayMismatch : firstMismatch;
      expect({ file: name, mismatch: check(saved.events) }).toEqual({ file: name, mismatch: null });
    }
  }, 600_000);
});
