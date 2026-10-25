/**
 * T-12 重放确定性（M2：基础投影部分）。
 * “同一事件序列重放两次，所有派生表逐行相同；摘要相同。”
 * 状态类 S1–S6 的重放在 M3 补上。
 */
import { describe, expect, test } from "bun:test";
import { P_TABLES } from "../../src/domain/projections/p";
import { advancedScenario, baseScenario } from "../fixtures/scenario";
import { openTempStore } from "./helpers";

describe("T-12 重放确定性", () => {
  test("同一序列重放两次：派生表逐行相同、摘要相同，且与增量维护的摘要一致", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents(advancedScenario());

      const first = store.replayTables();
      const second = store.replayTables();
      expect(second).toEqual(first);

      const replayDigests = store.replayDigests();
      for (const meta of P_TABLES) {
        const scanned = store.scannedDigest(meta.name);
        expect(replayDigests[meta.name]).toEqual(scanned);
        expect(store.storedDigest(meta.name)).toEqual(scanned);
      }
    } finally {
      cleanup();
    }
  });
});
