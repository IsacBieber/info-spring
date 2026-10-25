/**
 * T-21 增量 = 批量重放（事件与派生值 4.4）：随机序列逐条增量维护，最后与
 * “逐条套投影 + 最后一次全量算状态”的批量重放逐行比较。
 * S3 只比“有依据”的集合（4.2：父节点是另一组不变量，见 T-23）。
 */
import { describe, expect, test } from "bun:test";
import { DERIVED_TABLES } from "../../src/store/store";
import { asStoredEvents, generatePEvents } from "../fixtures/scenario";
import { openTempStore } from "./helpers";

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

describe("T-21 增量 = 批量重放", () => {
  test("固定种子：逐条增量后的派生表 = 从头重放的派生表", () => {
    for (const seed of [1, 2, 3]) {
      const { store, cleanup } = openTempStore();
      try {
        const generated = generatePEvents(seed, 80);
        for (const event of generated.events) store.appendEvents([event]);
        const incremental = store.dumpTables();
        const replay = store.replayTables();
        for (const meta of DERIVED_TABLES) {
          if (meta.name === "d_s3_evidence") {
            expect(evidenceFlags(replay[meta.name])).toEqual(evidenceFlags(incremental[meta.name]));
            continue;
          }
          expect(normalizedRows(replay[meta.name])).toEqual(normalizedRows(incremental[meta.name]));
        }
        // 批量重放后重放库的摘要也要等于增量库的摘要（两边都自洽）
        expect(store.replayDigests()).toEqual(
          Object.fromEntries(DERIVED_TABLES.map((meta) => [meta.name, store.scannedDigest(meta.name)])),
        );
      } finally {
        cleanup();
      }
    }
  }, 120_000);
});
