/**
 * T-20 增量 = 参考实现（J4）的 M2 部分：基础投影 P1–P9。
 *
 * 参考实现 test/oracle/p.ts 按定义直接从事件列表算、不复用正式代码；
 * 这里每追加一条事件就比较一次全部 P 表。随机序列来自 fixtures/scenario.ts 的
 * 最小生成器（正式的合法事件生成器在 M3，按测试方案第 5 节做）。
 */
import { describe, expect, test } from "bun:test";
import { P_TABLES } from "../../src/domain/projections/p";
import { asStoredEvents, generatePEvents } from "../fixtures/scenario";
import { computeOracle } from "../oracle/p";
import { openTempStore } from "./helpers";

const TABLE_NAMES = P_TABLES.map((meta) => meta.name);

/** 行归一化：列名排序、行按内容排序，只比较内容不比较顺序。 */
function normalizedRows(rows: readonly Record<string, unknown>[] | undefined): string[] {
  return (rows ?? [])
    .map((row) => {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(row).sort()) sorted[key] = row[key];
      return JSON.stringify(sorted);
    })
    .sort();
}

describe("T-20 增量 = 参考实现（P1–P9）", () => {
  test("固定种子逐条比较：每追加一条事件，全部 P 表都与参考实现一致", () => {
    for (const seed of [1, 2, 3, 7, 42]) {
      const { store, cleanup } = openTempStore();
      try {
        const generated = generatePEvents(seed, 60);
        const stored = asStoredEvents(generated.events);
        for (let index = 0; index < stored.length; index += 1) {
          const nextEvent = generated.events[index];
          if (nextEvent === undefined) break;
          store.appendEvents([nextEvent]);
          const oracle = computeOracle(stored.slice(0, index + 1), generated.sources);
          const actual = store.dumpTables();
          for (const table of TABLE_NAMES) {
            const actualRows = normalizedRows(actual[table]);
            const oracleRows = normalizedRows(oracle[table]);
            if (JSON.stringify(actualRows) !== JSON.stringify(oracleRows)) {
              throw new Error(
                `种子 ${seed} 第 ${index + 1} 条事件后 ${table} 不一致\n库：${JSON.stringify(actualRows)}\n参考：${JSON.stringify(oracleRows)}`,
              );
            }
          }
        }
      } finally {
        cleanup();
      }
    }
  }, 120_000);
});
