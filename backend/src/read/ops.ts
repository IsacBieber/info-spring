/**
 * 读操作（操作与接口 2.1；实现方案 M5）：trees / path / read / search / prepare / note / queue。
 * 每个读操作都发读取令牌（B4/B5 的输入）。
 */
import type { Store } from "../store/store";
import { orphanRecords, readingPath } from "../domain/derived/reading";
import { searchIndex } from "../search/index";
import { notePlainText } from "../notes/notes";
import { extractAbbreviations, normalizeText, textWidth } from "../../../shared/text";

export interface ReadToken {
  readonly token: string;
  readonly reads: ReadonlyArray<{ record_id: string; semantic_version: number }>;
}

function issueReadToken(store: Store, recordIds: readonly string[], at: string): ReadToken {
  const seen = new Set<string>();
  const reads: Array<{ record_id: string; semantic_version: number }> = [];
  for (const recordId of recordIds) {
    if (seen.has(recordId)) continue;
    const version = store.semanticVersion(recordId);
    if (version === null) continue;
    seen.add(recordId);
    reads.push({ record_id: recordId, semantic_version: version });
  }
  const token = store.issueToken(reads, at);
  return { token, reads };
}

// ---------------------------------------------------------------------------
// trees
// ---------------------------------------------------------------------------

export interface TreeInfo {
  readonly record_id: string;
  readonly title: string;
  readonly goal: string | null;
  readonly progress: string | null;
  readonly last_activity: number;
}

export interface TreesResult {
  readonly trees: TreeInfo[];
  readonly orphans: string[];
  readonly token: string;
}

export function trees(store: Store, at: string): TreesResult {
  const rows = store.db
    .query(
      "SELECT r.record_id, r.title, r.goal, r.progress, COALESCE(t.last_seq, 0) AS last_seq " +
        "FROM d_p1_records r LEFT JOIN d_s6_tree_activity t ON t.root_id = r.record_id " +
        "WHERE r.is_root = 1 ORDER BY last_seq DESC",
    )
    .all() as Array<{ record_id: string; title: string; goal: string | null; progress: string | null; last_seq: number }>;
  const result: TreeInfo[] = rows.map((row) => ({
    record_id: row.record_id,
    title: row.title,
    goal: row.goal,
    progress: row.progress,
    last_activity: row.last_seq,
  }));
  const token = issueReadToken(store, result.map((tree) => tree.record_id), at).token;
  return { trees: result, orphans: orphanRecords(store.db), token };
}

// ---------------------------------------------------------------------------
// path
// ---------------------------------------------------------------------------

export interface PathEntry {
  readonly record_id: string;
  readonly title: string;
  readonly purpose: string;
  readonly key_points: readonly string[];
  readonly detail: string;
  readonly superseded_by: string | null;
}

export interface PathResult {
  readonly root_id: string;
  readonly entries: PathEntry[];
  readonly next_from: number | null;
  readonly token: string;
}

/** 按阅读路径读一棵树，从第 from 篇起，最多约 maxChars 字宽。 */
export function path(store: Store, rootId: string, from: number, maxChars: number, at: string): PathResult {
  const pathEntries = readingPath(store.db, rootId);
  const entries: PathEntry[] = [];
  let used = 0;
  let index = Math.max(0, from);
  let nextFrom: number | null = null;
  for (; index < pathEntries.length; index += 1) {
    const entry = pathEntries[index];
    if (entry === undefined) break;
    const row = store.getRow("d_p1_records", "record_id = ?", [entry.record_id]);
    if (row === null) continue;
    const keyPoints: string[] = [];
    try {
      const parsed: unknown = JSON.parse(String(row["key_points"] ?? "[]"));
      if (Array.isArray(parsed)) {
        for (const keyPoint of parsed) {
          if (typeof keyPoint === "object" && keyPoint !== null) {
            const text = (keyPoint as { text?: unknown }).text;
            if (typeof text === "string") keyPoints.push(text);
          }
        }
      }
    } catch {
      // 坏 JSON 不影响读取
    }
    const view: PathEntry = {
      record_id: entry.record_id,
      title: String(row["title"] ?? ""),
      purpose: String(row["purpose"] ?? ""),
      key_points: keyPoints,
      detail: String(row["detail"] ?? ""),
      superseded_by: entry.superseded_by,
    };
    const cost = textWidth(`${view.title}${view.purpose}${view.detail}`);
    if (entries.length > 0 && used + cost > maxChars) {
      nextFrom = index;
      break;
    }
    entries.push(view);
    used += cost;
  }
  const token = issueReadToken(store, entries.map((entry) => entry.record_id), at).token;
  return { root_id: rootId, entries, next_from: nextFrom, token };
}

// ---------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------

export interface RelationView {
  readonly relation_id: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly reason: string;
}

export interface RecordView {
  readonly record_id: string;
  readonly title: string;
  readonly purpose: string;
  readonly key_points: readonly string[];
  readonly detail: string;
  readonly goal: string | null;
  readonly progress: string | null;
  readonly parent_id: string | null;
  readonly is_root: boolean;
  readonly valid: boolean;
  readonly superseded_by: string | null;
  readonly trust: "有争议" | "有依据" | "未核实";
  readonly versions: { semantic: number; position: number; content: number };
  readonly relations: RelationView[];
  readonly path: string[];
  readonly sources?: Array<{ source_id: string; text: string }>;
}

export interface ReadResult {
  readonly records: RecordView[];
  readonly missing: string[];
  readonly token: string;
}

export function read(
  store: Store,
  recordIds: readonly string[],
  at: string,
  includeSources = false,
): ReadResult {
  const records: RecordView[] = [];
  const missing: string[] = [];
  const readIds: string[] = [];
  for (const recordId of recordIds) {
    const row = store.getRow("d_p1_records", "record_id = ?", [recordId]);
    if (row === null) {
      missing.push(recordId);
      continue;
    }
    readIds.push(recordId);
    const versions = store.getRow("d_p2_versions", "record_id = ?", [recordId]);
    const valid = store.getRow("d_p6_valid", "record_id = ?", [recordId]);
    const contradictions = store.getRow("d_s1_contradictions", "record_id = ?", [recordId]);
    const evidence = store.getRow("d_s3_evidence", "record_id = ?", [recordId]);
    const trust =
      Number(contradictions?.["unresolved_count"] ?? 0) > 0
        ? "有争议"
        : Number(evidence?.["has_evidence"] ?? 0) === 1
          ? "有依据"
          : "未核实";
    const keyPoints: string[] = [];
    const sourceIds = new Set<string>();
    try {
      const parsed: unknown = JSON.parse(String(row["key_points"] ?? "[]"));
      if (Array.isArray(parsed)) {
        for (const keyPoint of parsed) {
          if (typeof keyPoint !== "object" || keyPoint === null) continue;
          const text = (keyPoint as { text?: unknown }).text;
          if (typeof text === "string") keyPoints.push(text);
          const cite = (keyPoint as { cite?: { source_id?: unknown } }).cite;
          if (cite !== undefined && typeof cite.source_id === "string") sourceIds.add(cite.source_id);
        }
      }
    } catch {
      // 忽略坏 JSON
    }
    const relationRows = store.db
      .query("SELECT relation_id, type, from_id, to_id, reason FROM d_p7_relations WHERE from_id = ? OR to_id = ?")
      .all(recordId, recordId) as Array<{ relation_id: string; type: string; from_id: string; to_id: string; reason: string }>;
    const path: string[] = [];
    let cursor: string | null = recordId;
    const seen = new Set<string>();
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      path.unshift(cursor);
      const parentRow = store.getRow("d_p1_records", "record_id = ?", [cursor]);
      const parent = parentRow?.["parent_id"];
      cursor = typeof parent === "string" ? parent : null;
    }
    const relations: RelationView[] = relationRows.map((relation) => ({
      relation_id: relation.relation_id,
      type: relation.type,
      from: relation.from_id,
      to: relation.to_id,
      reason: relation.reason,
    }));
    const view: RecordView = {
      record_id: recordId,
      title: String(row["title"] ?? ""),
      purpose: String(row["purpose"] ?? ""),
      key_points: keyPoints,
      detail: String(row["detail"] ?? ""),
      goal: typeof row["goal"] === "string" ? row["goal"] : null,
      progress: typeof row["progress"] === "string" ? row["progress"] : null,
      parent_id: typeof row["parent_id"] === "string" ? row["parent_id"] : null,
      is_root: Number(row["is_root"] ?? 0) === 1,
      valid: Number(valid?.["valid"] ?? 0) === 1,
      superseded_by: typeof valid?.["superseded_by"] === "string" ? valid["superseded_by"] : null,
      trust,
      versions: {
        semantic: Number(versions?.["semantic_version"] ?? 0),
        position: Number(versions?.["position_version"] ?? 0),
        content: Number(versions?.["content_version"] ?? 0),
      },
      relations,
      path,
      ...(includeSources
        ? {
            sources: store
              .readSources()
              .filter((source) => sourceIds.has(source.source_id))
              .map((source) => ({ source_id: source.source_id, text: source.text })),
          }
        : {}),
    };
    records.push(view);
  }
  const token = issueReadToken(store, readIds, at).token;
  return { records, missing, token };
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

export interface SearchHitView {
  readonly kind: "record" | "source" | "note";
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
}

export interface SearchResult {
  readonly hits: SearchHitView[];
  readonly token: string;
}

export function search(store: Store, query: string, at: string, limit = 20): SearchResult {
  const rawHits = searchIndex(store.db, query, limit);
  const hits: SearchHitView[] = [];
  const recordIds: string[] = [];
  for (const hit of rawHits) {
    if (hit.doc_kind === "record") {
      const row = store.getRow("d_p1_records", "record_id = ?", [hit.doc_id]);
      if (row === null) continue;
      recordIds.push(hit.doc_id);
      hits.push({
        kind: "record",
        id: hit.doc_id,
        title: String(row["title"] ?? ""),
        snippet: String(row["purpose"] ?? ""),
        score: hit.score,
      });
    } else if (hit.doc_kind === "note") {
      const row = store.getRow("d_notes", "note_id = ?", [hit.doc_id]);
      if (row === null) continue;
      hits.push({
        kind: "note",
        id: hit.doc_id,
        title: String(row["title"] ?? ""),
        snippet: notePlainText(String(row["blocks"] ?? "[]")).slice(0, 120),
        score: hit.score,
      });
    } else if (hit.doc_kind === "source") {
      const source = store.readSources().find((candidate) => candidate.source_id === hit.doc_id);
      if (source === undefined) continue;
      hits.push({ kind: "source", id: hit.doc_id, title: source.locator, snippet: source.text.slice(0, 120), score: hit.score });
    }
  }
  const token = issueReadToken(store, recordIds, at).token;
  return { hits, token };
}

// ---------------------------------------------------------------------------
// prepare（候选位置：先用初值权重；T-42 的拟合在 M11）
// ---------------------------------------------------------------------------

export interface Candidate {
  readonly record_id: string;
  readonly title: string;
  readonly path: string[];
  readonly score: number;
}

export interface PrepareResult {
  readonly candidates: Candidate[];
  readonly duplicates: string[];
  readonly unexplained_abbreviations: string[];
  readonly token: string;
}

function bigramOverlap(left: string, right: string): number {
  const grams = (text: string): Set<string> => {
    const chars = Array.from(normalizeText(text));
    const set = new Set<string>();
    for (let index = 0; index + 1 < chars.length; index += 1) {
      const a = chars[index];
      const b = chars[index + 1];
      if (a !== undefined && b !== undefined) set.add(a + b);
    }
    return set;
  };
  const leftGrams = grams(left);
  const rightGrams = grams(right);
  let shared = 0;
  for (const gram of leftGrams) if (rightGrams.has(gram)) shared += 1;
  return shared;
}

/** 候选挂载位置（前 5 个）与可能重复的标题。初值权重：文脉 2、最近活动 1。 */
export function getCandidateWeights(store: Store): { context: number; recency: number } {
  const row = store.db.query("SELECT value FROM kv WHERE key = ?").get("settings.candidate_weights") as
    | { value: string }
    | null;
  if (row === null) return { context: 2, recency: 1 };
  try {
    const parsed = JSON.parse(row.value) as { context?: unknown; recency?: unknown };
    return {
      context: typeof parsed.context === "number" ? parsed.context : 2,
      recency: typeof parsed.recency === "number" ? parsed.recency : 1,
    };
  } catch {
    return { context: 2, recency: 1 };
  }
}

export function prepare(
  store: Store,
  input: { title: string; purpose: string; key_points: readonly string[] },
  at: string,
  weights: { context: number; recency: number } = getCandidateWeights(store),
): PrepareResult {
  const rows = store.db
    .query(
      "SELECT r.record_id, r.title, r.purpose, r.detail, COALESCE(a.last_seq, 0) AS last_seq " +
        "FROM d_p1_records r LEFT JOIN d_s6_activity a ON a.record_id = r.record_id " +
        "JOIN d_p6_valid v ON v.record_id = r.record_id AND v.valid = 1",
    )
    .all() as Array<{ record_id: string; title: string; purpose: string; detail: string; last_seq: number }>;
  const maxSeq = rows.reduce((max, row) => Math.max(max, row.last_seq), 0) || 1;
  const queryText = `${input.title} ${input.purpose} ${input.key_points.join(" ")}`;
  const scored = rows
    .map((row) => {
      const overlap = bigramOverlap(queryText, `${row.title} ${row.purpose} ${row.detail}`);
      const recency = row.last_seq / maxSeq;
      return {
        record_id: row.record_id,
        title: row.title,
        path: readingAncestors(store, row.record_id),
        score: overlap * weights.context + recency * weights.recency,
      };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, 5);
  const normalizedTitle = normalizeText(input.title);
  const duplicates = rows
    .filter((row) => normalizeText(row.title) === normalizedTitle)
    .map((row) => row.record_id);
  const abbreviations = extractAbbreviations(queryText);
  const unexplained = abbreviations.filter((abbreviation) => {
    const pattern = new RegExp(`${abbreviation}\\s*[（(]`, "u");
    return !rows.some((row) => pattern.test(`${row.title} ${row.purpose} ${row.detail}`));
  });
  const token = issueReadToken(store, [...scored.map((row) => row.record_id), ...duplicates], at).token;
  return { candidates: scored, duplicates, unexplained_abbreviations: unexplained, token };
}

function readingAncestors(store: Store, recordId: string): string[] {
  const path: string[] = [];
  let cursor: string | null = recordId;
  const seen = new Set<string>();
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    path.unshift(cursor);
    const row = store.getRow("d_p1_records", "record_id = ?", [cursor]);
    const parent = row?.["parent_id"];
    cursor = typeof parent === "string" ? parent : null;
  }
  return path;
}

// ---------------------------------------------------------------------------
// note / queue（数据在 M8/M7；先给空结果，接口先定下来）
// ---------------------------------------------------------------------------

export interface NoteView {
  readonly note_id: string;
  readonly title: string;
  readonly folder_id: string;
  readonly rev: number;
  readonly trashed: boolean;
  readonly text: string;
}

export function note(store: Store, noteId: string | null): { notes: NoteView[] } {
  const rows = (
    noteId === null
      ? store.db.query("SELECT * FROM d_notes ORDER BY note_id").all()
      : store.db.query("SELECT * FROM d_notes WHERE note_id = ?").all(noteId)
  ) as Array<Record<string, unknown>>;
  return {
    notes: rows.map((row) => ({
      note_id: String(row["note_id"] ?? ""),
      title: String(row["title"] ?? ""),
      folder_id: String(row["folder_id"] ?? ""),
      rev: Number(row["rev"] ?? 0),
      trashed: Number(row["trashed"] ?? 0) === 1,
      text: notePlainText(String(row["blocks"] ?? "[]")),
    })),
  };
}

export function queue(): { proposals: [] } {
  return { proposals: [] };
}
