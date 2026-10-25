/**
 * T-13 重放自检（M2：全量重放部分；检查点与分段校验在 M11 补上）。
 *
 * - 库里的派生表 = 从头全量重放；
 * - 增量维护的摘要 = 直接扫描重算；
 * - 故意改坏一行派生表：校验能发现，并通过分桶定位到那一行（主键）。
 */
import { describe, expect, test } from "bun:test";
import { advancedScenario, baseScenario } from "../fixtures/scenario";
import { openTempStore } from "./helpers";

describe("T-13 全量重放自检", () => {
  test("干净的库：校验通过", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents(advancedScenario());
      const report = store.verifyFullReplay();
      expect(report.hashMismatches).toEqual([]);
      expect(report.replayMismatches).toEqual([]);
      expect(report.ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("改坏一行派生表：校验发现，并通过分桶定位到主键", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents(advancedScenario());
      store.db
        .query("UPDATE d_p2_versions SET semantic_version = 999 WHERE record_id = 'r2'")
        .run();

      const report = store.verifyFullReplay();
      expect(report.ok).toBe(false);

      // 摘要维护本身对不上（直接扫描发现的）
      expect(report.hashMismatches.some((mismatch) => mismatch.table === "d_p2_versions")).toBe(true);

      // 库 vs 从头重放：定位到表、分桶和主键
      const replayMismatch = report.replayMismatches.find(
        (mismatch) => mismatch.table === "d_p2_versions" && mismatch.bucket >= 0,
      );
      expect(replayMismatch).toBeDefined();
      expect(replayMismatch?.differingKeys).toContain("r2");
    } finally {
      cleanup();
    }
  });

  test("改坏事件以外的东西也能被发现：删掉一行派生表", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.db.query("DELETE FROM d_p8_decisions WHERE record_id = 'r3'").run();
      const report = store.verifyFullReplay();
      expect(report.ok).toBe(false);
      expect(
        report.replayMismatches.some(
          (mismatch) => mismatch.table === "d_p8_decisions" && mismatch.differingKeys.includes("r3"),
        ),
      ).toBe(true);
    } finally {
      cleanup();
    }
  });
});
