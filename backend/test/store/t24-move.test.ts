/**
 * T-24 移动（事件与派生值 4.3）：移动整棵子树后，root_id、阅读路径、游离清单
 * 与定义算出来的一致；移动成环被拒。
 */
import { describe, expect, test } from "bun:test";
import type { Store } from "../../src/store/store";
import { orphanRecords, readingPath } from "../../src/domain/derived/reading";
import { baseScenario } from "../fixtures/scenario";
import { openTempStore } from "./helpers";

function expectedRoots(store: Store): Map<string, string | null> {
  const records = store.dumpTables()["d_p1_records"] ?? [];
  const parent = new Map<string, string | null>();
  const hasRootState = new Map<string, boolean>();
  for (const row of records) {
    parent.set(String(row["record_id"] ?? ""), typeof row["parent_id"] === "string" ? row["parent_id"] : null);
    hasRootState.set(String(row["record_id"] ?? ""), (row["goal"] ?? null) !== null || (row["progress"] ?? null) !== null);
  }
  const rootOf = (id: string, seen = new Set<string>()): string | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const p = parent.get(id) ?? null;
    if (p === null) return hasRootState.get(id) === true ? id : null;
    return rootOf(p, seen);
  };
  const roots = new Map<string, string | null>();
  for (const id of parent.keys()) roots.set(id, rootOf(id));
  return roots;
}

function actualRoots(store: Store): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const row of store.dumpTables()["d_p5_roots"] ?? []) {
    map.set(String(row["record_id"] ?? ""), typeof row["root_id"] === "string" ? row["root_id"] : null);
  }
  return map;
}

describe("T-24 移动", () => {
  test("移动成环被拒，库不变", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        {
          type: "record_moved",
          actor: "agent:test",
          at: "2026-10-26T05:00:00+08:00",
          payload: { record_id: "r2", new_parent_id: "r3" },
        },
      ]);
      const before = JSON.stringify(store.dumpTables());
      expect(() =>
        store.appendEvents([
          {
            type: "record_moved",
            actor: "agent:test",
            at: "2026-10-26T05:00:01+08:00",
            payload: { record_id: "r3", new_parent_id: "r2" },
          },
        ]),
      ).toThrow();
      expect(JSON.stringify(store.dumpTables())).toBe(before);
    } finally {
      cleanup();
    }
  });

  test("移动整棵子树：root_id、阅读路径、游离清单与定义一致", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario()); // r1 根；r2、r3 是 r1 的子节点
      store.appendEvents([
        {
          type: "record_moved",
          actor: "agent:test",
          at: "2026-10-26T05:01:00+08:00",
          payload: { record_id: "r3", new_parent_id: "r2" },
        },
      ]);
      expect(actualRoots(store)).toEqual(expectedRoots(store));
      expect([...actualRoots(store).values()].every((root) => root === "r1")).toBe(true);
      expect(readingPath(store.db, "r1").map((entry) => entry.record_id)).toEqual(["r1", "r2", "r3"]);
      expect(orphanRecords(store.db)).toEqual([]);

      // 把 r2 整棵子树移成没有父节点：没有根现状，不算根，整棵变游离
      store.appendEvents([
        {
          type: "record_moved",
          actor: "agent:test",
          at: "2026-10-26T05:01:01+08:00",
          payload: { record_id: "r2", new_parent_id: null },
        },
      ]);
      const roots = actualRoots(store);
      expect(roots.get("r1")).toBe("r1");
      expect(roots.get("r2")).toBeNull();
      expect(roots.get("r3")).toBeNull();
      expect(expectedRoots(store)).toEqual(roots);
      expect(readingPath(store.db, "r1").map((entry) => entry.record_id)).toEqual(["r1"]);
      expect(orphanRecords(store.db)).toEqual(["r2", "r3"]);
    } finally {
      cleanup();
    }
  });
});
