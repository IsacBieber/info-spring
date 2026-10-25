/**
 * 回执里的相关记录（规则总表 H3）：与新内容引了重叠原文的全部有效记录，再加检索最相关的 3 条，
 * 让 Agent 一定看到可能冲突的旧记录。与原文重叠的不受“3 条”限制。
 */
import type { RelatedRecord } from "../../../shared/schema/requests";
import { findQuote } from "../../../shared/text";
import { searchIndex } from "../search/index";
import type { Store } from "../store/store";
import type { PlannedCite, ResolvedRequest } from "./resolve";

const SEARCH_RELATED = 3;

function citesOf(resolved: ResolvedRequest): PlannedCite[] {
  const cites: PlannedCite[] = [];
  for (const op of resolved.ops) {
    if (op.op === "create") for (const keyPoint of op.keyPoints) if (keyPoint.cite !== undefined) cites.push(keyPoint.cite);
    if (op.op === "revise" && op.value !== null && typeof op.value === "object") {
      const cite = (op.value as { cite?: PlannedCite }).cite;
      if (cite !== undefined) cites.push(cite);
    }
    if (op.op === "relate" && op.cite !== null) cites.push(op.cite);
  }
  return cites;
}

function textsOf(resolved: ResolvedRequest): string[] {
  const texts: string[] = [];
  for (const op of resolved.ops) {
    if (op.op === "create") texts.push(op.title, ...op.keyPoints.map((keyPoint) => keyPoint.text));
    if (op.op === "revise") {
      const value = op.value;
      if (typeof value === "string") texts.push(value);
      else if (value !== null && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") {
        texts.push(String((value as { text: string }).text));
      }
    }
  }
  return texts;
}

function isValid(store: Store, recordId: string): boolean {
  return Number(store.getRow("d_p6_valid", "record_id = ?", [recordId])?.["valid"] ?? 0) === 1;
}

export function relatedRecords(store: Store, resolved: ResolvedRequest, exclude: ReadonlySet<string>): RelatedRecord[] {
  const result: RelatedRecord[] = [];
  const seen = new Set<string>(exclude);
  const add = (recordId: string, why: RelatedRecord["why"]): void => {
    if (seen.has(recordId) || !isValid(store, recordId)) return;
    seen.add(recordId);
    result.push({ record_id: recordId, title: String(store.getRow("d_p1_records", "record_id = ?", [recordId])?.["title"] ?? ""), why });
  };
  const batchSources = new Map(resolved.sourcePlans.map((source) => [source.id, source.text]));
  for (const cite of citesOf(resolved)) {
    const text = batchSources.get(cite.source_id) ?? store.sourceText(cite.source_id);
    if (text === null) continue;
    const found = findQuote(text, cite.quote);
    if (found.kind !== "found") continue;
    const rows = store.db
      .query("SELECT record_id FROM d_p9_quote_ranges WHERE source_id = ? AND start < ? AND end > ? ORDER BY record_id")
      .all(cite.source_id, found.originalEnd, found.originalStart) as Array<{ record_id: string }>;
    for (const row of rows) add(row.record_id, "引了重叠的原文");
  }
  const query = textsOf(resolved).join(" ");
  if (query.trim().length > 0) {
    let added = 0;
    for (const hit of searchIndex(store.db, query, 50)) {
      if (added >= SEARCH_RELATED) break;
      if (hit.doc_kind !== "record" || seen.has(hit.doc_id) || !isValid(store, hit.doc_id)) continue;
      add(hit.doc_id, "检索相关");
      added += 1;
    }
  }
  return result;
}
