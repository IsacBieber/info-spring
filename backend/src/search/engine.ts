/**
 * 分层混合检索。
 *
 * 1. 精确：编号（r235、s12）、整条标题，直接置顶；
 * 2. 字面：各层单位各自 BM25，乘层权重，按实体汇总（最好的单位为主，别的层也命中再加一点）；
 * 3. 意思：有向量时（见 semantic.ts），对全部单位独立找意思相近的，按实体取最好；
 * 4. 两路按名次合并（RRF），按查询的样子调两路的分量：像编号/代码 → 偏字面；像一句话 → 偏意思；
 * 5. 两路都没有：单字兜底（weak）；
 * 6. 前几名分不出高下、又分在不同课题里：给出 clarify，让人挑“是不是这个”。
 *
 * 只读当前状态，不改库；同样的库、同样的查询、同样的向量 → 同样的结果。
 */
import { normalizeText } from "../../../shared/text";
import type { LibraryState } from "../engine/state";
import { LexicalIndex } from "./lexical";
import { normalizeSearch, tokenize } from "./tokenize";
import { noteUnits, recordUnits, sourceUnits, type EntityKind, type EntityUnits, type Layer, type Unit } from "./units";

/** 层权重：标题、要点最能代表一条记录；正文、原文只是“提到过”。 */
export const LAYER_WEIGHT: Readonly<Record<Layer, number>> = {
  title: 2.0,
  purpose: 1.5,
  point: 1.5,
  status: 1.0,
  detail: 1.0,
  source: 0.8,
  note: 1.0,
};

/** 意思一路的轻度层权重：过线判断仍用原始余弦，过线后再微调，避免原文段落压过标题或要点，也不让低分标题压过高分正文。 */
export const SEMANTIC_LAYER_WEIGHT: Readonly<Record<Layer, number>> = {
  title: 1.08,
  purpose: 1.05,
  point: 1.05,
  status: 1.0,
  detail: 1.0,
  source: 0.95,
  note: 1.0,
};

export const LAYER_LABEL: Readonly<Record<Layer, string>> = {
  title: "标题",
  purpose: "做什么",
  point: "关键结论",
  status: "目标与进展",
  detail: "正文",
  source: "原文",
  note: "笔记",
};

export type HitMode = "bigram" | "semantic" | "weak";

export interface Evidence {
  readonly layer: Layer;
  readonly text: string;
}

export interface EntityHit {
  readonly kind: EntityKind;
  readonly id: string;
  readonly score: number;
  readonly mode: HitMode;
  readonly exact: boolean;
  /** 命中最好的一两处（哪一层、哪段话）。 */
  readonly evidence: Evidence[];
}

export interface ClarifyOption {
  readonly kind: EntityKind;
  readonly id: string;
}

export interface SearchOutcome {
  readonly hits: EntityHit[];
  /** 前几名分不出高下、又不在同一处时：这些是“可能是这个”的候选，各来自不同的课题。 */
  readonly clarify: ClarifyOption[] | null;
  readonly shape: QueryShape;
}

/** 预先与当前状态对齐的一条单位向量。 */
export interface VectorEntry {
  readonly unit: Unit;
  readonly vector: Float32Array;
}

/** 按意思检索要用的：查询向量 + 单位向量（没有就是 undefined）。 */
export interface VectorSource {
  readonly query: Float32Array;
  vectorOf(unit: Unit): Float32Array | undefined;
  /** 可选快速路径：已与当前状态对齐的 (unit, vector) 列表，避免每次检索重复哈希查表。 */
  entriesFor?(state: LibraryState): readonly VectorEntry[] | undefined;
  /** 意思相近的下限（不同模型不同）。 */
  readonly floor: number;
}

export type QueryShape = "code" | "keywords" | "sentence";

/** 查询的样子：有编号/代码样的词、很短 → 字面为主；一句话 → 意思为主。 */
export function queryShape(query: string): QueryShape {
  const text = normalizeSearch(query);
  if (/[A-Za-z]+[_.\-]?\d|[a-z][A-Z]|_[a-z]|\b[a-z]+\.[a-z]+\b/u.test(text) && text.length <= 40) return "code";
  const wide = [...text].filter((char) => /[\p{Script=Han}]/u.test(char)).length;
  const words = text.split(/[\s,，、]+/u).filter((part) => part.length > 0).length;
  if (wide <= 6 && words <= 3) return "keywords";
  return "sentence";
}

const SHAPE_WEIGHTS: Readonly<Record<QueryShape, { lexical: number; semantic: number }>> = {
  code: { lexical: 1, semantic: 0.3 },
  keywords: { lexical: 1, semantic: 0.8 },
  sentence: { lexical: 0.8, semantic: 1.2 },
};

/**
 * 问句里的口头词：“怎么”“之前那个”之类，几乎每段话都可能有，用来打分只会带进噪音。
 * 只在查询里还有别的词时才去掉（整句都是这些词时照常搜）。
 */
const QUERY_STOP = new Set(["怎么", "么办", "什么", "如何", "为什", "是不", "不是", "有没", "没有", "之前", "那个", "这个", "哪个", "哪些", "关于", "一下", "一个", "我们", "你们", "可以", "应该", "的话", "以前", "上次", "那次", "来着", "多少"]);

const RRF_K = 60;
/** 每路最多取多少个实体参加合并。 */
const POOL = 60;
const WEAK_RECORDS = 5;
const WEAK_OTHERS = 5;
/** 第一名领先不到这个倍数，就算“分不出高下”。 */
const CLEAR_LEAD = 1.3;
const CLARIFY_MAX = 4;
/** 反问候选的分数至少是第一名的多少。 */
const CLARIFY_RATIO = 0.6;

interface Tracked {
  signature: string;
  ordinals: number[];
}

/** 一个库的检索索引：派生数据，按当前状态懒同步，丢了随时能重建。 */
export class SearchIndex {
  readonly lexical = new LexicalIndex();
  private readonly tracked = new Map<string, Tracked>();
  private syncedSeq = -1;
  private syncedSources = 0;
  private syncedState: LibraryState | null = null;
  /** 新出现的单位（给按意思检索的后台编码用）。 */
  private readonly listeners = new Set<(units: Unit[]) => void>();

  onNewUnits(listener: (units: Unit[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  allUnits(): Unit[] {
    return this.lexical.units.filter((unit): unit is Unit => unit !== undefined);
  }

  /** 和当前状态对齐：库没变就什么都不做；变了只替换签名变了的实体。 */
  sync(state: LibraryState): void {
    if (this.syncedState === state && this.syncedSeq === state.seq) return;
    // 同一对象只追加事件，取代和移入回收站均保留实体。撤回、事务回滚会换状态，需重新核对全库。
    const incremental = this.syncedState === state && this.syncedSeq < state.seq;
    const seen = incremental ? null : new Set<string>();
    const added: Unit[] = [];
    const update = (key: string, next: EntityUnits | null): void => {
      seen?.add(key);
      const current = this.tracked.get(key);
      if (next === null) {
        if (current !== undefined) {
          for (const ordinal of current.ordinals) this.lexical.remove(ordinal);
          this.tracked.delete(key);
        }
        return;
      }
      // 换状态后，笔记版本号或原文长度相同也可能是不同内容。
      if (current?.signature === next.signature && (incremental || key.startsWith("record:"))) return;
      if (current !== undefined) for (const ordinal of current.ordinals) this.lexical.remove(ordinal);
      this.tracked.set(key, { signature: next.signature, ordinals: next.units.map((unit) => this.lexical.add(unit)) });
      added.push(...next.units);
    };
    for (const record of state.records.values()) {
      if (incremental && record.lastSeq <= this.syncedSeq) continue;
      update(`record:${record.id}`, recordUnits(state, record.id));
    }
    if (!incremental || this.syncedSources !== state.sources.size) {
      for (const id of state.sources.keys()) {
        const key = `source:${id}`;
        if (!incremental || !this.tracked.has(key)) update(key, sourceUnits(state, id));
      }
    }
    for (const id of state.notes.keys()) update(`note:${id}`, noteUnits(state, id));
    if (seen !== null) {
      for (const key of this.tracked.keys()) if (!seen.has(key)) update(key, null);
    }
    const compacted = this.lexical.compact();
    if (compacted !== null) {
      for (const tracked of this.tracked.values()) tracked.ordinals = tracked.ordinals.map((ordinal) => compacted.get(ordinal)!);
    }
    this.syncedState = state;
    this.syncedSeq = state.seq;
    this.syncedSources = state.sources.size;
    if (added.length > 0) for (const listener of this.listeners) listener(added);
  }

  search(state: LibraryState, query: string, options: { limit?: number; vectors?: VectorSource | null } = {}): SearchOutcome {
    this.sync(state);
    const limit = options.limit ?? 20;
    const shape = queryShape(query);
    const { terms, chars } = tokenize(query);
    const unique = [...new Set(terms)];
    const content = unique.filter((term) => !QUERY_STOP.has(term));
    const queryTerms = content.length > 0 ? content : unique;
    const queryChars = [...new Set(chars)];

    const exact = this.exactMatches(state, query);
    const lexical = this.lexicalRank(queryTerms);
    const semantic = options.vectors ? this.semanticRank(state, options.vectors) : new Map<string, Scored>();

    const weights = SHAPE_WEIGHTS[shape];
    const fused = new Map<string, number>();
    const addRanks = (ranked: Map<string, Scored>, weight: number): void => {
      [...ranked.entries()]
        .sort((left, right) => right[1].score - left[1].score || compareKeys(left[0], right[0]))
        .slice(0, POOL)
        .forEach(([key], rank) => fused.set(key, (fused.get(key) ?? 0) + weight / (RRF_K + rank + 1)));
    };
    addRanks(lexical, weights.lexical);
    addRanks(semantic, weights.semantic);
    // 精确命中压过一切
    for (const key of exact) fused.set(key, (fused.get(key) ?? 0) + 1);

    let hits: EntityHit[] = [...fused.entries()].map(([key, score]) => {
      const [kind, id] = splitKey(key);
      const lex = lexical.get(key);
      const sem = semantic.get(key);
      const exactEvidence: Evidence[] = exact.has(key) && lex === undefined ? [{ layer: "title", text: this.titleText(kind, id) }] : [];
      const evidence = mergeEvidence([...exactEvidence, ...(lex?.evidence ?? [])], sem?.evidence ?? []);
      return { kind, id, score, mode: lex !== undefined || exact.has(key) ? "bigram" : "semantic", exact: exact.has(key), evidence };
    });

    if (hits.length === 0 && queryChars.length > 0) hits = this.weakRank(queryChars);

    hits.sort((left, right) => modeRank(left.mode) - modeRank(right.mode) || right.score - left.score || compareKeys(`${left.kind}:${left.id}`, `${right.kind}:${right.id}`));
    hits = hits.slice(0, limit);
    return { hits, clarify: clarifyOptions(state, hits, leadIsClear(state, lexical)), shape };
  }

  private titleText(kind: EntityKind, id: string): string {
    const ordinals = this.tracked.get(`${kind}:${id}`)?.ordinals ?? [];
    for (const ordinal of ordinals) {
      const unit = this.lexical.units[ordinal];
      if (unit?.layer === "title") return unit.text;
    }
    return "";
  }

  private exactMatches(state: LibraryState, query: string): Set<string> {
    const text = normalizeSearch(query);
    const keys = new Set<string>();
    const lower = text.toLowerCase();
    if (state.records.get(lower)?.valid === true) keys.add(`record:${lower}`);
    if (state.sources.has(lower)) keys.add(`source:${lower}`);
    if (state.notes.get(lower)?.trashed === false) keys.add(`note:${lower}`);
    if (text.length >= 2) {
      for (const id of state.titles.get(normalizeText(query))) if (state.records.get(id)?.valid === true) keys.add(`record:${id}`);
    }
    return keys;
  }

  /** 字面一路：单位 BM25 × 层权重 → 按实体汇总；覆盖查询词太少的不要。 */
  private lexicalRank(terms: readonly string[]): Map<string, Scored> {
    const known = terms.filter((term) => this.lexical.df(term) > 0);
    if (known.length === 0) return new Map();
    const idfOf = new Map(known.map((term) => [term, this.lexical.idf(term)]));
    const totalIdf = [...idfOf.values()].reduce((sum, value) => sum + value, 0);
    const byEntity = new Map<string, { scores: Array<{ score: number; unit: Unit }>; matched: Set<string> }>();
    for (const [ordinal, { score, matched }] of this.lexical.score(known)) {
      const unit = this.lexical.units[ordinal];
      if (unit === undefined) continue;
      const key = `${unit.kind}:${unit.id}`;
      let entry = byEntity.get(key);
      if (entry === undefined) byEntity.set(key, (entry = { scores: [], matched: new Set() }));
      entry.scores.push({ score: score * LAYER_WEIGHT[unit.layer], unit });
      for (const term of matched) entry.matched.add(term);
    }
    // 查询词多时，只沾一两个词的不算（否则一句长问题会召回一大片）
    const minimumCoverage = known.length >= 3 ? 0.3 : 0;
    const result = new Map<string, Scored>();
    for (const [key, entry] of byEntity) {
      let matchedIdf = 0;
      for (const term of entry.matched) matchedIdf += idfOf.get(term) ?? 0;
      const coverage = totalIdf === 0 ? 0 : matchedIdf / totalIdf;
      if (coverage < minimumCoverage) continue;
      entry.scores.sort((left, right) => right.score - left.score);
      // 最好的单位为主，别处也命中再加一点：长文命中多块不至于霸榜
      const combined = (entry.scores[0]?.score ?? 0) + 0.3 * (entry.scores[1]?.score ?? 0) + 0.1 * (entry.scores[2]?.score ?? 0);
      result.set(key, {
        score: combined * (0.5 + 0.5 * coverage),
        evidence: entry.scores.slice(0, 2).map(({ unit }) => ({ layer: unit.layer, text: excerpt(unit.text, [...entry.matched]) })),
      });
    }
    return result;
  }

  /** 意思一路：对全部有向量的单位算余弦（向量已归一化，点积即余弦），过线后乘轻度层权重，按实体保留前两名。 */
  private semanticRank(state: LibraryState, vectors: VectorSource): Map<string, Scored> {
    interface TopTwo {
      firstScore: number;
      firstUnit: Unit;
      secondScore: number;
    }
    const best = new Map<string, TopTwo>();
    const visit = (unit: Unit, vector: Float32Array): void => {
      const raw = dot(vectors.query, vector);
      if (raw < vectors.floor) return;
      const score = raw * SEMANTIC_LAYER_WEIGHT[unit.layer];
      const key = `${unit.kind}:${unit.id}`;
      const entry = best.get(key);
      if (entry === undefined) {
        best.set(key, { firstScore: score, firstUnit: unit, secondScore: Number.NEGATIVE_INFINITY });
        return;
      }
      if (score > entry.firstScore || (score === entry.firstScore && compareKeys(unit.key, entry.firstUnit.key) < 0)) {
        entry.secondScore = entry.firstScore;
        entry.firstScore = score;
        entry.firstUnit = unit;
      } else if (score > entry.secondScore) {
        entry.secondScore = score;
      }
    };
    const fast = vectors.entriesFor?.(state);
    if (fast !== undefined) {
      for (const entry of fast) visit(entry.unit, entry.vector);
    } else {
      for (const unit of this.lexical.units) {
        if (unit === undefined) continue;
        const vector = vectors.vectorOf(unit);
        if (vector !== undefined) visit(unit, vector);
      }
    }
    const result = new Map<string, Scored>();
    for (const [key, entry] of best) {
      const second = entry.secondScore === Number.NEGATIVE_INFINITY ? 0 : entry.secondScore;
      result.set(key, {
        score: entry.firstScore + 0.05 * second,
        evidence: [{ layer: entry.firstUnit.layer, text: excerpt(entry.firstUnit.text, []) }],
      });
    }
    return result;
  }

  /** 单字兜底：二元组和意思都没命中时，按单字找；覆盖不到查询一半汉字的不算。 */
  private weakRank(chars: readonly string[]): EntityHit[] {
    const minimum = Math.max(1, Math.ceil(chars.length / 2));
    const byEntity = new Map<string, { score: number; matched: Set<string>; unit: Unit }>();
    for (const [ordinal, { score, matched }] of this.lexical.score(chars)) {
      const unit = this.lexical.units[ordinal];
      if (unit === undefined) continue;
      const key = `${unit.kind}:${unit.id}`;
      const entry = byEntity.get(key);
      const weighted = score * LAYER_WEIGHT[unit.layer];
      if (entry === undefined) byEntity.set(key, { score: weighted, matched: new Set(matched), unit });
      else {
        for (const char of matched) entry.matched.add(char);
        if (weighted > entry.score) {
          entry.score = weighted;
          entry.unit = unit;
        }
      }
    }
    const ranked = [...byEntity.entries()]
      .filter(([, entry]) => entry.matched.size >= Math.min(minimum, chars.length))
      .sort((left, right) => right[1].score - left[1].score || compareKeys(left[0], right[0]));
    const records = ranked.filter(([key]) => key.startsWith("record:")).slice(0, WEAK_RECORDS);
    const others = ranked.filter(([key]) => !key.startsWith("record:")).slice(0, WEAK_OTHERS);
    return [...records, ...others].map(([key, entry]) => {
      const [kind, id] = splitKey(key);
      return { kind, id, score: entry.score * 0.3, mode: "weak", exact: false, evidence: [{ layer: entry.unit.layer, text: excerpt(entry.unit.text, [...entry.matched].map((char) => char.slice(2))) }] };
    });
  }
}

interface Scored {
  readonly score: number;
  readonly evidence: Evidence[];
}

function modeRank(mode: HitMode): number {
  return mode === "weak" ? 1 : 0;
}

function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function splitKey(key: string): [EntityKind, string] {
  const index = key.indexOf(":");
  return [key.slice(0, index) as EntityKind, key.slice(index + 1)];
}

function dot(left: Float32Array, right: Float32Array): number {
  const length = left.length < right.length ? left.length : right.length;
  let sum0 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let sum3 = 0;
  let index = 0;
  const limit = length - 3;
  for (; index < limit; index += 4) {
    sum0 += left[index]! * right[index]!;
    sum1 += left[index + 1]! * right[index + 1]!;
    sum2 += left[index + 2]! * right[index + 2]!;
    sum3 += left[index + 3]! * right[index + 3]!;
  }
  let sum = sum0 + sum1 + sum2 + sum3;
  for (; index < length; index += 1) {
    sum += left[index]! * right[index]!;
  }
  return sum;
}

function mergeEvidence(lexical: Evidence[], semantic: Evidence[]): Evidence[] {
  const merged: Evidence[] = [];
  for (const item of [...lexical, ...semantic]) {
    if (merged.length >= 2) break;
    if (!merged.some((existing) => existing.layer === item.layer && existing.text === item.text)) merged.push(item);
  }
  return merged;
}

const EXCERPT = 90;

/** 片段：围绕第一个命中词截一段（命中词是二元组或拉丁词）。 */
export function excerpt(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= EXCERPT) return flat;
  const lower = flat.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const index = lower.indexOf(term.toLowerCase());
    if (index >= 0 && (at < 0 || index < at)) at = index;
  }
  if (at < 0) return `${flat.slice(0, EXCERPT)}…`;
  const start = Math.max(0, at - 30);
  const end = Math.min(flat.length, start + EXCERPT);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

/** 根到这条记录的编号链。 */
function chainOf(state: LibraryState, id: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  for (let cursor: string | null = id; cursor !== null && !seen.has(cursor); cursor = state.records.get(cursor)?.parent ?? null) {
    seen.add(cursor);
    chain.unshift(cursor);
  }
  return chain;
}

/**
 * 候选按“课题”分组：分在几棵树里就按树分；都在同一棵树里就按根下的第一级分支分（根本身归它自己那组）。
 */
function topicGrouper(state: LibraryState, ids: readonly string[]): (id: string) => string {
  const roots = new Set(ids.map((id) => chainOf(state, id)[0] ?? id));
  if (roots.size > 1) return (id) => chainOf(state, id)[0] ?? id;
  return (id) => chainOf(state, id).slice(0, 2).join("/");
}

/**
 * 要不要反问“是不是这个”：
 * - 结果全是弱匹配或全靠意思找到的 → 问；
 * - 第一名领先不明显、且前几名分布在不同课题里 → 问。
 * 候选每个课题取一条，最多 4 条。精确命中不问。
 */
function clarifyOptions(state: LibraryState, hits: readonly EntityHit[], leadClear: boolean): ClarifyOption[] | null {
  if (hits.length < 2 || hits[0]?.exact === true) return null;
  const records = hits.filter((hit) => hit.kind === "record");
  if (records.length < 2) return null;
  const uncertain = hits.every((hit) => hit.mode !== "bigram");
  if (!uncertain && leadClear) return null;
  const options: ClarifyOption[] = [];
  const topics = new Set<string>();
  // 只从分数接近第一名的里挑；有字面命中时，不拿只靠意思沾边的来问
  const literal = records.some((hit) => hit.mode === "bigram");
  const top = records[0]?.score ?? 0;
  const candidates = records.filter((hit) => hit.score >= top * CLARIFY_RATIO && (!literal || hit.mode === "bigram")).slice(0, 10);
  const topicOf = topicGrouper(state, candidates.map((hit) => hit.id));
  for (const hit of candidates) {
    const topic = topicOf(hit.id);
    if (topics.has(topic)) continue;
    topics.add(topic);
    options.push({ kind: hit.kind, id: hit.id });
    if (options.length >= CLARIFY_MAX) break;
  }
  return options.length >= 2 ? options : null;
}

/** 字面一路里，第一名记录是否明显领先第二名（合并后的名次分太接近，看不出领先，所以看原始分）。 */
function leadIsClear(state: LibraryState, lexical: ReadonlyMap<string, Scored>): boolean {
  const scores = [...lexical.entries()]
    .filter(([key]) => key.startsWith("record:") && state.records.get(key.slice(7))?.valid === true)
    .map(([, scored]) => scored.score)
    .sort((left, right) => right - left);
  if (scores.length === 0) return false;
  if (scores.length === 1) return true;
  return (scores[0] ?? 0) >= (scores[1] ?? 0) * CLEAR_LEAD;
}

/** 每个库一份索引（按 Library 对象挂，库关掉随之回收）。 */
const INDEXES = Symbol.for("info-spring.search-index");
const indexes: WeakMap<object, SearchIndex> = ((globalThis as Record<symbol, unknown>)[INDEXES] ??= new WeakMap<object, SearchIndex>()) as WeakMap<object, SearchIndex>;

export function searchIndexOf(owner: object): SearchIndex {
  let index = indexes.get(owner);
  if (index === undefined) indexes.set(owner, (index = new SearchIndex()));
  return index;
}
