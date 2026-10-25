/**
 * 检索（R11）与候选挂载位置（待解算法问题 P1）。索引在内存里（state.search：字符二元组 → 记录）。
 *
 * P1：按 idf 取自身相似度最高的约 128 条有效记录，连同它们的祖先当候选父节点，重排：
 *   score(u) = 自身 · sim(u) + 子 · max(sim(u 的子记录)) + 后代 · Σ sim(更远后代) / 2^(距离 − 1)
 * 被取代的记录不当候选；取前 5。权重从设置读（T-42 用创建历史拟合），没有就用初值。
 */
import { bigrams, findQuote, normalizeText } from "../../../shared/text";
import type { LibraryState } from "../engine/state";
import type { Ledger } from "../persist/ledger";
import type { ResolvedRequest } from "../rules/plan";
import { blocksToPlainText } from "./notes";

export interface CandidateWeights {
  readonly self: number;
  readonly child: number;
  readonly descendants: number;
}

export const DEFAULT_WEIGHTS: CandidateWeights = { self: 1, child: 0.8, descendants: 0.5 };
const TOP_HITS = 128;
const TOP_CANDIDATES = 5;
const SEARCH_RELATED = 3;

export function candidateWeights(ledger: Ledger): CandidateWeights {
  const raw = ledger.getSetting("candidate_weights");
  if (raw === null) return DEFAULT_WEIGHTS;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof CandidateWeights, unknown>>;
    const pick = (key: keyof CandidateWeights): number => (typeof parsed[key] === "number" ? (parsed[key] as number) : DEFAULT_WEIGHTS[key]);
    return { self: pick("self"), child: pick("child"), descendants: pick("descendants") };
  } catch {
    return DEFAULT_WEIGHTS;
  }
}

/** 自身相似度：共有二元组的 idf 之和，log(1 + N / df)。只算有效记录；exclude 里的不算（留一法用）。 */
export function similarities(state: LibraryState, text: string, exclude: ReadonlySet<string> = new Set()): Map<string, number> {
  const index = state.search;
  const total = state.records.size || 1;
  const sums = new Float64Array(index.size);
  const hit: number[] = [];
  for (const gram of bigrams(text)) {
    const postings = index.get(gram);
    if (postings.size === 0) continue;
    const idf = Math.log(1 + total / postings.size); // 恒大于 0，所以 0 就是“还没命中”
    for (const ordinal of postings) {
      if (sums[ordinal] === 0) hit.push(ordinal);
      sums[ordinal] = (sums[ordinal] ?? 0) + idf;
    }
  }
  const scores = new Map<string, number>();
  for (const ordinal of hit) {
    const id = index.idOf(ordinal);
    if (!exclude.has(id) && state.records.get(id)?.valid === true) scores.set(id, sums[ordinal] ?? 0);
  }
  return scores;
}

function byScore(left: [string, number], right: [string, number]): number {
  return right[1] - left[1] || (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
}

export function rankCandidates(state: LibraryState, text: string, weights: CandidateWeights, exclude: ReadonlySet<string> = new Set()): Array<{ record_id: string; score: number }> {
  const sims = similarities(state, text, exclude);
  const self = new Map<string, number>();
  const bestChild = new Map<string, number>();
  const farther = new Map<string, number>();
  for (const [id, sim] of [...sims].sort(byScore).slice(0, TOP_HITS)) {
    self.set(id, sim);
    const seen = new Set([id]);
    let distance = 1;
    for (let ancestor = state.records.get(id)?.parent ?? null; ancestor !== null && !seen.has(ancestor); ancestor = state.records.get(ancestor)?.parent ?? null) {
      seen.add(ancestor);
      if (distance === 1) bestChild.set(ancestor, Math.max(bestChild.get(ancestor) ?? 0, sim));
      else farther.set(ancestor, (farther.get(ancestor) ?? 0) + sim / 2 ** (distance - 1));
      distance += 1;
    }
  }
  const ranked: Array<[string, number]> = [];
  for (const id of new Set([...self.keys(), ...bestChild.keys(), ...farther.keys()])) {
    if (exclude.has(id) || state.records.get(id)?.valid !== true) continue;
    ranked.push([id, weights.self * (self.get(id) ?? sims.get(id) ?? 0) + weights.child * (bestChild.get(id) ?? 0) + weights.descendants * (farther.get(id) ?? 0)]);
  }
  return ranked.sort(byScore).slice(0, TOP_CANDIDATES).map(([record_id, score]) => ({ record_id, score }));
}

export interface SearchHit {
  readonly kind: "record" | "source" | "note";
  readonly id: string;
  readonly score: number;
}

function overlap(queryGrams: ReadonlySet<string>, text: string): number {
  const grams = bigrams(text);
  let shared = 0;
  for (const gram of queryGrams) if (grams.has(gram)) shared += 1;
  return shared;
}

/** 在记录、原文、笔记里搜（记录走索引；原文和笔记数量少，直接比）。 */
export function searchAll(state: LibraryState, query: string, limit = 20): SearchHit[] {
  const queryGrams = bigrams(query);
  if (queryGrams.size === 0) return [];
  const hits: SearchHit[] = [...similarities(state, query)].map(([id, score]) => ({ kind: "record", id, score }));
  const minimum = Math.max(1, Math.ceil(queryGrams.size / 2));
  for (const source of state.sources.values()) {
    const shared = overlap(queryGrams, source.text);
    if (shared >= minimum) hits.push({ kind: "source", id: source.id, score: shared });
  }
  for (const note of state.notes.values()) {
    if (note.trashed) continue;
    const shared = overlap(queryGrams, `${note.title}\n${blocksToPlainText(note.blocks)}`);
    if (shared >= minimum) hits.push({ kind: "note", id: note.id, score: shared });
  }
  return hits.sort((left, right) => right.score - left.score || (left.id < right.id ? -1 : 1)).slice(0, limit);
}

export interface RelatedRecord {
  readonly record_id: string;
  readonly title: string;
  readonly why: "引了重叠的原文" | "检索相关";
}

/**
 * 回执里的相关记录（H3）：与新内容引了重叠原文的全部有效记录，再加检索最相关的 3 条。
 * 写入前算（看的是写入前的库），排除本批改到的记录。
 */
export function relatedRecords(state: LibraryState, resolved: ResolvedRequest, exclude: ReadonlySet<string>): RelatedRecord[] {
  const result: RelatedRecord[] = [];
  const seen = new Set(exclude);
  const add = (id: string, why: RelatedRecord["why"]): void => {
    const record = state.records.get(id);
    if (seen.has(id) || record?.valid !== true) return;
    seen.add(id);
    result.push({ record_id: id, title: record.title, why });
  };
  const batchSources = new Map(resolved.sourcePlans.map((source) => [source.id, source.text]));
  const texts: string[] = [];
  for (const op of resolved.ops) {
    const cites: Array<{ source_id: string; quote: string }> = [];
    if (op.op === "create") {
      texts.push(op.title, ...op.keyPoints.map((keyPoint) => keyPoint.text));
      for (const keyPoint of op.keyPoints) if (keyPoint.cite !== undefined) cites.push(keyPoint.cite);
    }
    if (op.op === "revise") {
      const value = op.value as { text?: unknown; cite?: { source_id: string; quote: string } } | string | null;
      if (typeof value === "string") texts.push(value);
      else if (value !== null && typeof value === "object") {
        if (typeof value.text === "string") texts.push(value.text);
        if (value.cite !== undefined) cites.push(value.cite);
      }
    }
    if (op.op === "relate" && op.cite !== null) cites.push(op.cite);
    for (const cite of cites) {
      const text = batchSources.get(cite.source_id) ?? state.sources.get(cite.source_id)?.text;
      if (text === undefined) continue;
      const found = findQuote(text, cite.quote);
      if (found.kind !== "found") continue;
      const overlapping = [...state.rangesBySource.get(cite.source_id)].flatMap((key) => {
        const range = state.quoteRanges.get(key);
        return range !== undefined && range.start < found.originalEnd && found.originalStart < range.end ? [range.record_id] : [];
      });
      for (const id of overlapping.sort()) add(id, "引了重叠的原文");
    }
  }
  const query = normalizeText(texts.join(" "));
  if (query.length > 0) {
    let added = 0;
    for (const [id] of [...similarities(state, query)].sort(byScore)) {
      if (added >= SEARCH_RELATED) break;
      if (seen.has(id)) continue;
      add(id, "检索相关");
      added += 1;
    }
  }
  return result;
}
