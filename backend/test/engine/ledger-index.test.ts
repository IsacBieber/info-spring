import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { Ledger } from "../../src/persist/ledger";
import { openTempStore } from "../support/helpers";

test("现有 v3 库自动补调用索引，归档查询走索引且排除作废事件", () => {
  const { store, dir, cleanup } = openTempStore();
  const path = join(dir, "spring.db");
  try {
    store.ledger.transaction(() => store.ledger.appendEvents([
      { type: "content_revised", actor: "agent:test", at: "2026-10-27T00:00:00Z", callId: "a", payload: { record_id: "r1", aspect: "detail", value: "一" } },
      { type: "content_revised", actor: "agent:test", at: "2026-10-27T00:00:00Z", callId: "a", payload: { record_id: "r1", aspect: "detail", value: "二" } },
      { type: "content_revised", actor: "agent:test", at: "2026-10-27T00:00:00Z", callId: "a", payload: { record_id: "r2", aspect: "detail", value: "三" } },
      { type: "content_revised", actor: "agent:test", at: "2026-10-27T00:00:00Z", callId: "b", payload: { record_id: "r3", aspect: "detail", value: "四" } },
    ]));
    store.ledger.addVoided([3], 4);
    store.ledger.close();
    const old = new Database(path);
    old.exec("DROP INDEX idx_events_call_id");
    old.close();
    const reopened = Ledger.open(path);
    try {
      expect(reopened.recordsWrittenBy(["a", "b"])).toEqual(new Map([["a", ["r1"]], ["b", ["r3"]]]));
      expect(reopened.recordsWrittenBy([]).size).toBe(0);
      const plan = reopened.db.query("EXPLAIN QUERY PLAN SELECT call_id, seq, json_extract(payload, '$.record_id') FROM events WHERE call_id IN (SELECT value FROM json_each(?))").all('["a","b"]') as Array<{ detail: string }>;
      expect(plan.some((row) => row.detail.includes("idx_events_call_id"))).toBe(true);
      expect(reopened.readEvents().length).toBe(4);
    } finally { reopened.close(); }
  } finally { cleanup(); }
});
