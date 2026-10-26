/**
 * 读操作（操作与接口 2.1）：trees / path / read / search / prepare / note。全部直接读内存状态。
 * 每个读操作都发读取令牌（B4/B5 的输入）。
 */
import type { PathEntry, PathResponse, ReadResponse, RecordView, TreesResponse } from "../../../shared/schema/api";
import { abbreviationsIn, explainedIn, normalizeText, textWidth } from "../../../shared/text";
import { allRoots, childrenOf, isRoot, type LibraryState, type RecordState } from "../engine/state";
import { issueToken, type OpContext } from "./context";
import { blocksToPlainText } from "./notes";
import { candidateWeights, rankCandidates, searchAll, type CandidateWeights } from "./search";

export type Trust = "有争议" | "有依据" | "未核实";

/** 可信状态（E2）：有未解决矛盾为“有争议”；否则有依据为“有依据”；其余“未核实”。 */
export function trustOf(record: RecordState): Trust {
  if (record.contradictions > 0) return "有争议";
  return record.evidence ? "有依据" : "未核实";
}

/** 根到这条记录的路径。 */
export function pathTo(state: LibraryState, recordId: string): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  for (let cursor: string | null = recordId; cursor !== null && !seen.has(cursor); cursor = state.records.get(cursor)?.parent ?? null) {
    seen.add(cursor);
    path.unshift(cursor);
  }
  return path;
}

/** 游离记录（R2）：不是根、且从任何根都走不到。 */
export function orphans(state: LibraryState, roots: ReadonlyMap<string, string | null> = allRoots(state)): string[] {
  return [...roots].filter(([, root]) => root === null).map(([id]) => id).sort();
}

// ---- trees ----------------------------------------------------------------

export function trees(ctx: OpContext): TreesResponse {
  const state = ctx.library.state;
  const roots = allRoots(state);
  const last = new Map<string, number>();
  for (const record of state.records.values()) {
    const root = roots.get(record.id) ?? null;
    if (root !== null) last.set(root, Math.max(last.get(root) ?? 0, record.lastSeq));
  }
  const result = [...state.records.values()]
    .filter(isRoot)
    .map((record) => ({ record_id: record.id, title: record.title, goal: record.goal, progress: record.progress, last_activity: last.get(record.id) ?? 0 }))
    .sort((left, right) => right.last_activity - left.last_activity || (left.record_id < right.record_id ? -1 : 1));
  return { trees: result, orphans: orphans(state, roots), token: issueToken(ctx, result.map((tree) => tree.record_id)) };
}

// ---- path ------------------------------------------------------------------

/** 阅读路径（E5）：从根按树的顺序深度优先；被取代的只给出指向，仍穿过它（下面可能还挂着有效记录）。 */
export function readingPath(state: LibraryState, rootId: string): RecordState[] {
  const result: RecordState[] = [];
  const stack = [rootId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const record = state.records.get(id);
    if (record === undefined) continue;
    result.push(record);
    const children = childrenOf(state, id);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]?.id ?? "");
  }
  return result;
}

export function path(ctx: OpContext, input: { root: string; from?: number; max_chars?: number }): PathResponse {
  const records = readingPath(ctx.library.state, input.root);
  const maxChars = input.max_chars ?? 20_000;
  const entries: PathEntry[] = [];
  let used = 0;
  let nextFrom: number | null = null;
  for (let index = Math.max(0, input.from ?? 0); index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) break;
    const entry: PathEntry = record.valid
      ? { record_id: record.id, title: record.title, purpose: record.purpose, key_points: record.keyPoints.map((keyPoint) => keyPoint.text), detail: record.detail, superseded_by: null }
      : { record_id: record.id, title: record.title, purpose: "", key_points: [], detail: "", superseded_by: record.supersededBy };
    const cost = textWidth(`${entry.title}${entry.purpose}${entry.detail}`);
    if (entries.length > 0 && used + cost > maxChars) {
      nextFrom = index;
      break;
    }
    entries.push(entry);
    used += cost;
  }
  return { root_id: input.root, entries, next_from: nextFrom, token: issueToken(ctx, entries.map((entry) => entry.record_id)) };
}

// ---- read ------------------------------------------------------------------

export function recordView(state: LibraryState, record: RecordState, includeSources: boolean): RecordView {
  const relations = [...state.relationsOf.get(record.id)].sort().flatMap((id) => {
    const relation = state.relations.get(id);
    return relation === undefined ? [] : [{ relation_id: relation.id, type: relation.type, from: relation.from, to: relation.to, reason: relation.reason }];
  });
  const sourceIds = [...new Set(record.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))];
  return {
    record_id: record.id,
    title: record.title,
    purpose: record.purpose,
    key_points: record.keyPoints.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, cite: keyPoint.cite ?? null })),
    detail: record.detail,
    goal: record.goal,
    progress: record.progress,
    parent_id: record.parent,
    is_root: isRoot(record),
    valid: record.valid,
    superseded_by: record.supersededBy,
    decision: record.marked,
    trust: trustOf(record),
    review_pending: record.lastChecked > record.lastJudged,
    versions: { semantic: record.semantic, position: record.position, content: record.content },
    relations,
    path: pathTo(state, record.id),
    ...(includeSources
      ? { sources: sourceIds.flatMap((id) => {
          const source = state.sources.get(id);
          return source === undefined ? [] : [{ source_id: id, locator: source.locator, text: source.text }];
        }) }
      : {}),
  };
}

export function read(ctx: OpContext, input: { ids: readonly string[]; include_sources?: boolean }): ReadResponse {
  const state = ctx.library.state;
  const records: RecordView[] = [];
  const missing: string[] = [];
  for (const id of input.ids) {
    const record = state.records.get(id);
    if (record === undefined) missing.push(id);
    else records.push(recordView(state, record, input.include_sources === true));
  }
  return { records, missing, token: issueToken(ctx, records.map((record) => record.record_id)) };
}

// ---- search ----------------------------------------------------------------

export interface SearchHitView {
  readonly kind: "record" | "source" | "note";
  readonly id: string;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  /** bigram=正常命中；weak=二元组零命中后的单字兜底（只是字面相关，不是结论）。 */
  readonly mode: "bigram" | "weak";
}

export interface SearchResponse {
  readonly hits: SearchHitView[];
  readonly token: string;
  /** 命中全是弱匹配（含没有命中）：调用方应换词或向用户确认术语，别把“没搜到”当“库里没有”。 */
  readonly weak: boolean;
  readonly hint?: string;
}

export function search(ctx: OpContext, input: { query: string; limit?: number }): SearchResponse {
  const state = ctx.library.state;
  const hits = searchAll(state, input.query, input.limit ?? 20).flatMap((hit): SearchHitView[] => {
    if (hit.kind === "record") {
      const record = state.records.get(hit.id);
      return record === undefined ? [] : [{ kind: "record", id: hit.id, title: record.title, snippet: record.purpose, score: hit.score, mode: hit.mode }];
    }
    if (hit.kind === "source") {
      const source = state.sources.get(hit.id);
      return source === undefined ? [] : [{ kind: "source", id: hit.id, title: source.locator, snippet: source.text.slice(0, 120), score: hit.score, mode: hit.mode }];
    }
    const note = state.notes.get(hit.id);
    return note === undefined ? [] : [{ kind: "note", id: hit.id, title: note.title, snippet: blocksToPlainText(note.blocks).slice(0, 120), score: hit.score, mode: hit.mode }];
  });
  const weak = hits.every((hit) => hit.mode === "weak");
  const token = issueToken(ctx, hits.filter((hit) => hit.kind === "record").map((hit) => hit.id));
  if (hits.length === 0) {
    return { hits, token, weak, hint: "没有命中。库里可能没有这个说法，也可能术语不同（例如“单例”对“单实验”）：先换关键词，或直接告诉用户“库里没有”。" };
  }
  if (weak) return { hits, token, weak, hint: "以下全是弱匹配（二元组没命中，按单字兜底），只说明字面相关、不是结论；换更准的词，或先向用户确认术语。" };
  return { hits, token, weak };
}

// ---- prepare ---------------------------------------------------------------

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

/**
 * 归档前的准备：前 5 个候选父节点（P1）、标题相同的已有记录（C8）、还没解释过的缩写（C13）。
 * exclude 只给留一法用（T-42：把这条记录和它的子树当作还不存在）。
 */
export function prepareFor(state: LibraryState, input: { title: string; purpose: string; key_points: readonly string[] }, weights: CandidateWeights, exclude: ReadonlySet<string> = new Set()): Omit<PrepareResult, "token"> {
  const query = `${input.title} ${input.purpose} ${input.key_points.join(" ")}`;
  const candidates = rankCandidates(state, query, weights, exclude).map((candidate) => ({
    record_id: candidate.record_id,
    title: state.records.get(candidate.record_id)?.title ?? "",
    path: pathTo(state, candidate.record_id),
    score: candidate.score,
  }));
  const duplicates = [...state.titles.get(normalizeText(input.title))].filter((id) => !exclude.has(id)).sort();
  const unexplained = [...new Set(abbreviationsIn(query))].filter((abbreviation) => state.abbreviations.get(abbreviation).size === 0 && !explainedIn(query, abbreviation));
  return { candidates, duplicates, unexplained_abbreviations: unexplained };
}

export function prepare(ctx: OpContext, input: { title: string; purpose: string; key_points: readonly string[] }): PrepareResult {
  const result = prepareFor(ctx.library.state, input, candidateWeights(ctx.library.ledger));
  return { ...result, token: issueToken(ctx, [...result.candidates.map((candidate) => candidate.record_id), ...result.duplicates]) };
}

// ---- note ------------------------------------------------------------------

export interface NoteView {
  readonly note_id: string;
  readonly title: string;
  readonly folder_id: string;
  readonly rev: number;
  readonly trashed: boolean;
  readonly text: string;
}

export function note(ctx: OpContext, input: { id?: string }): { notes: NoteView[]; folders: Array<{ folder_id: string; name: string; parent_id: string | null }> } {
  const state = ctx.library.state;
  const notes = [...state.notes.values()].filter((item) => input.id === undefined || item.id === input.id).sort((left, right) => (left.id < right.id ? -1 : 1));
  return {
    notes: notes.map((item) => ({ note_id: item.id, title: item.title, folder_id: item.folder, rev: item.rev, trashed: item.trashed, text: blocksToPlainText(item.blocks) })),
    folders: [...state.folders.values()].map((folder) => ({ folder_id: folder.id, name: folder.name, parent_id: folder.parent })),
  };
}
