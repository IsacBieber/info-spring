import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { NewEvent } from "../../../shared/schema/events";
import { Ledger } from "../../src/persist/ledger";
import { openTempStore } from "../support/helpers";

test("笔记更新时间按笔记编号分组：第十二次保存不能回退到第九次", () => {
  const ledger = Ledger.open(":memory:");
  try {
    ledger.transaction(() => ledger.appendEvents(Array.from({ length: 12 }, (_, i): NewEvent => ({ type: "note_saved", actor: "user", at: `2026-10-${String(i + 1).padStart(2, "0")}T00:00:00Z`, payload: { note_id: "n1", base_rev: i, blocks: [] } }))));
    expect(ledger.lastNoteTimes().get("n1")).toBe("2026-10-12T00:00:00Z");
    ledger.addVoided([12], 13);
    expect(ledger.lastNoteTimes().get("n1")).toBe("2026-10-11T00:00:00Z");
  } finally { ledger.close(); }
});

test("笔记显示时间的覆盖索引随现有 v3 库补齐，乱序时间仍按 MAX(ts) 且排除作废事件", () => {
  const { store, dir, cleanup } = openTempStore();
  const path = join(dir, "spring.db");
  try {
    store.ledger.transaction(() => store.ledger.appendEvents([
      { type: "note_created", actor: "user", at: "2026-10-10", payload: { note_id: "n1", folder_id: "", title: "笔记" } },
      { type: "note_saved", actor: "user", at: "2026-10-12", payload: { note_id: "n1", base_rev: 0, blocks: [] } },
      { type: "note_moved", actor: "user", at: "2026-10-11", payload: { note_id: "n1", folder_id: "" } },
      { type: "note_trashed", actor: "user", at: "2026-10-14", payload: { note_id: "n1" } },
      { type: "note_restored", actor: "user", at: "2026-10-13", payload: { note_id: "n1" } },
      { type: "note_created", actor: "user", at: "2026-10-09", payload: { note_id: "n2", folder_id: "", title: "另一篇" } },
    ]));
    store.ledger.addVoided([4], 7);
    store.close();
    const old = new Database(path);
    old.exec("DROP INDEX idx_events_note_times");
    old.close();
    const reopened = Ledger.open(path);
    try {
      expect(reopened.lastNoteTimes()).toEqual(new Map([["n1", "2026-10-13"], ["n2", "2026-10-09"]]));
      expect(reopened.readEvents()).toHaveLength(6);
    } finally { reopened.close(); }
  } finally { cleanup(); }
});
