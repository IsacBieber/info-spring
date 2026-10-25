/** T-11 事务原子性（A5）：流水线每一步之后注入异常，库、摘要都与调用前完全一致。 */
import { describe, expect, test } from "bun:test";
import { APPEND_STEPS } from "../../src/store/store";
import { P_TABLES } from "../../src/domain/projections/p";
import { advancedScenario, baseScenario } from "../fixtures/scenario";
import { openTempStore } from "./helpers";
import type { Store } from "../../src/store/store";

function snapshot(store: Store): string {
  return JSON.stringify({
    events: store.eventCount(),
    sources: store.readSources(),
    tables: store.dumpTables(),
    digests: P_TABLES.map((meta) => store.storedDigest(meta.name)),
    buckets: P_TABLES.map((meta) => [0, 1, 2, 255].map((bucket) => store.storedBucketDigest(meta.name, bucket))),
  });
}

describe("T-11 事务原子性", () => {
  test("每个子步骤之后注入异常：整批回滚，库和摘要不变", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const before = snapshot(store);
      for (const failingStep of APPEND_STEPS) {
        expect(() =>
          store.appendEvents(advancedScenario(), {
            onStep: (step) => {
              if (step === failingStep) throw new Error(`测试注入：${step} 之后失败`);
            },
          }),
        ).toThrow();
        expect(snapshot(store)).toBe(before);
        expect(store.eventCount()).toBe(4);
      }
    } finally {
      cleanup();
    }
  });

  test("投影过程中途抛错（事件前提不成立）也整批回滚", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const before = snapshot(store);
      // 第二条事件引用了不存在的记录：第一条已插入、第二条在投影时抛错
      expect(() =>
        store.appendEvents([
          {
            type: "content_revised",
            actor: "agent:test",
            at: "2026-10-26T02:30:00+08:00",
            payload: { record_id: "r2", aspect: "title", value: "先改一条" },
          },
          {
            type: "content_revised",
            actor: "agent:test",
            at: "2026-10-26T02:30:01+08:00",
            payload: { record_id: "不存在的记录", aspect: "title", value: "会失败" },
          },
        ]),
      ).toThrow();
      expect(snapshot(store)).toBe(before);
    } finally {
      cleanup();
    }
  });
});
