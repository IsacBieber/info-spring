/**
 * 搜索索引（事件与派生值 3.6、R11）：字符二元组倒排。
 * 写入事务里增量维护；查询按二元组取交集再打分。
 */
import type { Database } from "bun:sqlite";
import { normalizeText } from "../../../shared/text";

export type DocKind = "record" | "source" | "note";

function gramSet(text: string): Set<string> {
  const chars = Array.from(normalizeText(text));
  const grams = new Set<string>();
  for (const char of chars) grams.add(char); // 单字查询也能命中
  for (let index = 0; index + 1 < chars.length; index += 1) {
    const left = chars[index];
    const right = chars[index + 1];
    if (left !== undefined && right !== undefined) grams.add(left + right);
  }
  return grams;
}

export function unindexDoc(db: Database, kind: DocKind, docId: string): void {
  db.query("DELETE FROM search_index WHERE doc_kind = ? AND doc_id = ?").run(kind, docId);
}

export function indexDoc(db: Database, kind: DocKind, docId: string, text: string): void {
  unindexDoc(db, kind, docId);
  const insert = db.query(
    "INSERT OR IGNORE INTO search_index (gram, doc_kind, doc_id) VALUES (?, ?, ?)",
  );
  for (const gram of gramSet(text)) insert.run(gram, kind, docId);
}

export interface SearchHit {
  readonly doc_kind: DocKind;
  readonly doc_id: string;
  readonly score: number;
  readonly matched_grams: number;
}

/** 按查询的二元组取候选文档，按命中二元组数排序。 */
export function searchIndex(db: Database, query: string, limit = 20): SearchHit[] {
  const grams = [...gramSet(query)];
  if (grams.length === 0) return [];
  const placeholders = grams.map(() => "?").join(", ");
  const rows = db
    .query(
      `SELECT doc_kind, doc_id, COUNT(*) AS matched FROM search_index WHERE gram IN (${placeholders}) ` +
        "GROUP BY doc_kind, doc_id ORDER BY matched DESC, doc_kind, doc_id LIMIT ?",
    )
    .all(...grams, limit) as Array<{ doc_kind: DocKind; doc_id: string; matched: number }>;
  return rows.map((row) => ({
    doc_kind: row.doc_kind,
    doc_id: row.doc_id,
    score: row.matched,
    matched_grams: row.matched,
  }));
}
