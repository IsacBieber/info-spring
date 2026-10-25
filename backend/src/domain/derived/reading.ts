/**
 * 阅读路径与游离清单（事件与派生值 3.4 R1、R2；M5 读操作也会用）。
 * 这里直接查派生表，不缓存。
 */
import type { Database } from "bun:sqlite";

export interface ReadingEntry {
  readonly record_id: string;
  /** 已被取代时指向取代它的记录（E5：跳过并指向新记录）。 */
  readonly superseded_by: string | null;
}

interface ChildRow {
  readonly child_id: string;
  readonly added_seq: number;
  readonly valid: number;
  readonly superseded_by: string | null;
}

/** 从根按树的顺序（加入父节点的先后）深度优先列出有效记录；被取代的跳过并带出指向。 */
export function readingPath(db: Database, rootId: string): ReadingEntry[] {
  const entries: ReadingEntry[] = [];
  const stack: string[] = [rootId];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const recordId = stack.pop();
    if (recordId === undefined || visited.has(recordId)) continue;
    visited.add(recordId);
    const row = db
      .query("SELECT valid, superseded_by FROM d_p6_valid WHERE record_id = ?")
      .get(recordId) as { valid: number; superseded_by: string | null } | null;
    if (row !== null && row.valid === 0) {
      entries.push({ record_id: recordId, superseded_by: row.superseded_by });
      continue;
    }
    entries.push({ record_id: recordId, superseded_by: null });
    const children = db
      .query(
        "SELECT c.child_id, c.added_seq, v.valid, v.superseded_by FROM d_p4_children c " +
          "JOIN d_p6_valid v ON v.record_id = c.child_id " +
          "WHERE c.parent_id = ? ORDER BY c.added_seq DESC",
      )
      .all(recordId) as ChildRow[];
    for (const child of children) stack.push(child.child_id);
  }
  return entries;
}

/** 游离清单（R2）：root_id 不指向任何根（NULL，或指向一条不是根/不存在的记录）。 */
export function orphanRecords(db: Database): string[] {
  const rows = db
    .query(
      "SELECT p.record_id FROM d_p5_roots p " +
        "LEFT JOIN d_p1_records r ON r.record_id = p.root_id AND r.is_root = 1 " +
        "WHERE p.root_id IS NULL OR r.record_id IS NULL " +
        "ORDER BY p.record_id",
    )
    .all() as Array<{ record_id: string }>;
  return rows.map((row) => row.record_id);
}
