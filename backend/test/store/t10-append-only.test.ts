/** T-10 只追加（A1、A2）：对 events、sources、voided、calls 直接 UPDATE、DELETE 全部失败。 */
import { describe, expect, test } from "bun:test";
import { baseScenario } from "../fixtures/scenario";
import { openTempStore } from "./helpers";

describe("T-10 只追加", () => {
  test("events / sources / voided / calls 的 UPDATE、DELETE 全部失败，内容不变", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const db = store.db;
      db.query("INSERT INTO voided (seq, voided_by) VALUES (1, 99)").run();
      db.query(
        "INSERT INTO calls (call_id, ts, entry, op, ok) VALUES ('c1', '2026-10-26T02:00:00+08:00', 'cli', 'commit', 1)",
      ).run();
      db.query("INSERT INTO tokens (token, ts, reads) VALUES ('t1', '2026-10-26T02:00:00+08:00', '[]')").run();
      db.query("INSERT INTO rwsets (seq, reads, writes) VALUES (1, '[]', '[]')").run();

      const attempts: Array<() => void> = [
        () => db.query("UPDATE events SET actor = 'x' WHERE seq = 1").run(),
        () => db.query("DELETE FROM events WHERE seq = 1").run(),
        () => db.query("UPDATE sources SET locator = 'x' WHERE source_id = 's1'").run(),
        () => db.query("DELETE FROM sources WHERE source_id = 's1'").run(),
        () => db.query("UPDATE voided SET voided_by = 1 WHERE seq = 1").run(),
        () => db.query("DELETE FROM voided WHERE seq = 1").run(),
        () => db.query("UPDATE calls SET ok = 0 WHERE call_id = 'c1'").run(),
        () => db.query("DELETE FROM calls WHERE call_id = 'c1'").run(),
        () => db.query("UPDATE tokens SET ts = 'x' WHERE token = 't1'").run(),
        () => db.query("DELETE FROM tokens WHERE token = 't1'").run(),
        () => db.query("UPDATE rwsets SET reads = '[]' WHERE seq = 1").run(),
        () => db.query("DELETE FROM rwsets WHERE seq = 1").run(),
      ];
      for (const attempt of attempts) {
        expect(attempt).toThrow();
      }

      // 失败之后的库和失败之前一样
      expect(store.eventCount()).toBe(4);
      expect(store.readSources()).toHaveLength(1);
      const events = store.readEvents();
      expect(events[0]?.actor).toBe("agent:test");
      expect(db.query("SELECT ok FROM calls WHERE call_id = 'c1'").get()).toEqual({ ok: 1 });
    } finally {
      cleanup();
    }
  });
});
