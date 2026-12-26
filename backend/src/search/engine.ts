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
import { searchSpans } from "../../../shared/search-fragments";
import { searchQuery, type QueryShape, type SearchQuery, type SearchMode } from "./query";
export { queryShape, type QueryShape, type SearchMode } from "./query";
import type { LibraryState } from "../engine/state";
import { takeTextChanges } from "../engine/text-changes";
import { LexicalIndex } from "./lexical";
import { intentMatch, searchIntent, type SearchIntent } from "./intent";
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
  purpose: 1.03,
  point: 1.03,
  status: 1.0,
  detail: 1.0,
  source: 0.98,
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
  readonly match: "id" | "title" | "phrase" | "keyword" | "both" | "semantic" | "weak";
  readonly terms: string[];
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
  /** 仅供检索问句兜底。复核判重、关联推荐和自定义模型保持严格门槛。 */
  readonly hintFloor?: number;
  /** 本地中文模型的笔记关联参数。查询、判重和其他模型不用。 */
  readonly association?: { title: Float32Array | undefined; strong: number };
}

export interface SearchOptions {
  readonly limit?: number;
  readonly vectors?: VectorSource | null;
  readonly kind?: EntityKind | undefined;
  readonly mode?: SearchMode | undefined;
}

const SHAPE_WEIGHTS: Readonly<Record<QueryShape, { lexical: number; semantic: number }>> = {
  code: { lexical: 1, semantic: 0.3 },
  keywords: { lexical: 1, semantic: 0.8 },
  sentence: { lexical: 0.8, semantic: 1.2 },
};

const RRF_K = 12;
/** 每路最多取多少个实体参加合并。 */
const POOL = 60;
const WEAK_RECORDS = 5;
const WEAK_OTHERS = 5;
/** 第一名领先不到这个倍数，就算“分不出高下”。 */
const CLEAR_LEAD = 1.3;
const CLARIFY_MAX = 4;
/** 反问候选的分数至少是第一名的多少。 */
// 融入 BM25 分差后名次分的跨度变大，仍要给相近的不同课题各留一个候选。
const CLARIFY_RATIO = 0.42;

interface Tracked {
  signature: string;
  ordinals: number[];
  title: string;
}

/** 一个库的检索索引：派生数据，按当前状态懒同步，丢了随时能重建。 */
export class SearchIndex {
  readonly lexical = new LexicalIndex();
  private readonly tracked = new Map<string, Tracked>();
  private readonly titles = new Map<string, Set<string>>();
  /** 原文只追加。换状态时从版本链重建，查询时不扫描全库。 */
  private readonly previousSources = new Set<string>();
  private readonly normalizedText = new WeakMap<Unit, string>();
  private syncedSeq = -1;
  private syncedSources = 0;
  private syncedState: LibraryState | null = null;
  private revision = 0;
  get contentRevision(): number { return this.revision; }
  /** 只通知实际变动的单位，让向量索引同步淘汰已不用的旧版本。 */
  private readonly listeners = new Set<(added: Unit[], removed: Unit[]) => void>();

  onUnitsChanged(listener: (added: Unit[], removed: Unit[]) => void): () => void {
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
    if (!incremental) this.previousSources.clear();
    const changes = takeTextChanges(state, incremental ? this.syncedSeq : -1);
    const seen = incremental ? null : new Set<string>();
    const added: Unit[] = [];
    const removed: Unit[] = [];
    const update = (key: string, next: EntityUnits | null): void => {
      seen?.add(key);
      if (key.startsWith("source:")) {
        const previous = state.sources.get(key.slice(7))?.previous;
        if (previous) this.previousSources.add(previous);
      }
      const current = this.tracked.get(key);
      // 换状态后，笔记版本号或原文长度相同也可能是不同内容。
      if (next && current?.signature === next.signature && (incremental || key.startsWith("record:"))) return;
      if (current || next) this.revision++;
      if (current) {
        for (const ordinal of current.ordinals) {
          if (this.listeners.size) removed.push(this.lexical.units[ordinal]!);
          this.lexical.remove(ordinal);
        }
        const keys = this.titles.get(current.title);
        keys?.delete(key);
        if (keys?.size === 0) this.titles.delete(current.title);
        this.tracked.delete(key);
      }
      if (!next) return;
      const title = normalizeSearch(next.units.find(unit => unit.layer === "title")?.text ?? "").toLowerCase();
      if (title) {
        const keys = this.titles.get(title) ?? new Set<string>();
        keys.add(key);
        this.titles.set(title, keys);
      }
      this.tracked.set(key, { title, signature: next.signature, ordinals: next.units.map(unit => this.lexical.add(unit)) });
      added.push(...next.units);
    };
    if (changes) {
      for (const key of changes) {
        const [kind, id] = splitKey(key);
        update(key, kind === "record" ? recordUnits(state, id) : kind === "note" ? noteUnits(state, id) : sourceUnits(state, id));
      }
    } else {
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
    }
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
    if (added.length || removed.length) for (const listener of this.listeners) listener(added, removed);
  }

  search(state: LibraryState, query: string, options: SearchOptions = {}): SearchOutcome {
    this.sync(state);
    return this.rank(state, searchQuery(query), options);
  }

  /** 在保存过的笔记上找相关内容。按稀有度选少量共享词，避免用整篇笔记发起查询。 */
  related(state: LibraryState, noteId: string, vectors: VectorSource | null, limit = 6): EntityHit[] {
    this.sync(state);
    const units = this.noteUnits(noteId);
    if (!units.length) return [];
    const weights = new Map<string, { count: number; title: boolean }>();
    for (const unit of units) {
      for (const term of new Set(tokenize(unit.text).terms)) {
        if (term.length < 2 || /^\d+$/u.test(term)) continue;
        const weight = weights.get(term) ?? { count: 0, title: false };
        weight.count++;
        weight.title ||= unit.layer === "title";
        weights.set(term, weight);
      }
    }
    const terms = [...weights.entries()]
      .filter(([term, info]) => this.lexical.df(term) > info.count)
      .map(([term, info]) => ({ term, weight: (info.title ? 2 : 1) * this.lexical.idf(term) * Math.log2(1 + info.count) }))
      .sort((a, b) => b.weight - a.weight || compareKeys(a.term, b.term))
      .slice(0, 20).map(item => item.term);
    return this.rank(state, { shape: "sentence", terms, chars: [], text: "", strict: false, identifier: undefined }, { limit, vectors }, noteId).hits;
  }

  noteUnits(noteId: string): Unit[] {
    const ordinals = this.tracked.get("note:" + noteId)?.ordinals ?? [];
    return ordinals.map(i => this.lexical.units[i]!);
  }

  /** 只在融合后的候选池复核分句和版本，完整标题、编号与原句保留精确检索语义。 */
  private refineIntent(
    state: LibraryState, intent: SearchIntent, fused: Map<string, number>,
    lexical: ReadonlyMap<string, Scored>, semantic: ReadonlyMap<string, Scored>, exact: ReadonlyMap<string, string>,
  ) {
    const focused = new Map<string, { unit: Unit; clause: string }>();
    const weak = new Set<string>();
    let strongestConflict = 0;
    for (const [key, score] of fused) {
      if (exact.has(key)) continue;
      const lex = lexical.get(key), sem = semantic.get(key);
      const units = new Set<Unit>();
      const tracked = this.tracked.get(key);
      // 除命中片段外，至多补篇名和开头。不会为每次查询重扫长文。
      for (const unit of [lex?.unit, lex?.another, sem?.unit]) if (unit) units.add(unit);
      for (const ordinal of tracked?.ordinals.slice(0, 2) ?? []) {
        const unit = this.lexical.units[ordinal];
        if (unit) units.add(unit);
      }
      const source = key.startsWith("source:") ? state.sources.get(key.slice(7)) : undefined;
      const version = source && this.previousSources.has(source.id) ? -1 : source?.previous ? 1 : 0;
      const { aligned, conflict, evidence } = intentMatch(intent, units, tracked?.title ?? "", version);
      if (conflict) {
        weak.add(key);
        strongestConflict = Math.max(strongestConflict, score);
      } else if (aligned) fused.set(key, score * 1.1);
      if (evidence) focused.set(key, evidence);
    }
    // 明确相反的结论只作线索。不能把分数远低于它的无关项递补成强命中。
    if (strongestConflict) {
      for (const [key, score] of fused) {
        if (exact.has(key) || (!weak.has(key) && score >= strongestConflict * CLARIFY_RATIO)) continue;
        weak.add(key);
        fused.set(key, score * 0.1);
      }
    }
    return { focused, weak };
  }

  private rank(state: LibraryState, parsed: SearchQuery, options: SearchOptions, relatedTo?: string): SearchOutcome {
    const { text, shape, strict, chars } = parsed;
    const limit = options.limit ?? 20;
    if ((!text && !relatedTo) || limit <= 0) return { hits: [], clarify: null, shape };
    const vectors = strict || options.mode === "keyword" ? null : options.vectors;
    const semanticOnly = !!vectors && options.mode === "semantic";
    const kind = options.kind;
    const exact = this.exactMatches(state, text, kind);
    const lexical = semanticOnly ? new Map<string, Scored>() : this.lexicalRank(parsed, kind);
    const hints = !relatedTo && shape === "sentence" && vectors?.hintFloor !== undefined ? new Map<string, Scored>() : undefined;
    const semantic = vectors && (!parsed.identifier || semanticOnly) ? this.semanticRank(state, vectors, kind, hints) : new Map<string, Scored>();
    if (relatedTo) {
      for (const results of [lexical, semantic]) {
        results.delete("note:" + relatedTo);
        for (const [key, hit] of results) if (hit.unit.kind === "source") results.delete(key);
      }
      if (vectors?.association) this.refineAssociations(state, relatedTo, vectors, lexical, semantic);
    }
    const fused = fuse(parsed, lexical, semantic, vectors?.floor, semanticOnly, limit);
    const intent = searchIntent(parsed);
    const refined = intent && this.refineIntent(state, intent, fused, lexical, semantic, exact);

    for (const [key, reason] of exact) {
      // 编号优先于碰巧同名的标题。
      let bonus = reason === "id" ? 2 : 1;
      // 同名原文按明确的换版关系破平局。旧版仍是完整标题命中，编号和原句查询不变。
      if (!strict && reason === "title" && exact.size > 1 && key.startsWith("source:")) {
        const id = key.slice(7);
        const previous = state.sources.get(id)?.previous;
        if (previous && !this.previousSources.has(id) && exact.get("source:" + previous) === "title") bonus += 0.05;
      }
      fused.set(key, (fused.get(key) ?? 0) + bonus);
    }
    // 仅有孤立的词命中时仍给线索。保留 BM25 原顺序，不再扫描全库的单字倒排表。
    const partial = !relatedTo && !fused.size && lexical.size > 0 && !semanticOnly;
    if (partial) for (const [key, item] of lexical) fused.set(key, 0.0001 * item.score / (1 + item.score));
    const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1] || compareKeys(a[0], b[0]));
    // 只为实际返回的条目生成摘录。常见词可能命中数万条。
    let hits: EntityHit[] = ranked.slice(0, limit).map(([key, score]) => {
      const [kind, id] = splitKey(key);
      const literal = lexical.get(key);
      const lex = !partial && literal?.confidence === 0 ? undefined : literal;
      const sem = semantic.get(key);
      const pinned = exact.get(key);
      const weak = partial || refined?.weak.has(key);
      const match = pinned ?? (weak ? "weak" : strict ? "phrase" : lex && sem ? "both" : lex ? "keyword" : "semantic");
      const terms = lex?.terms ?? (pinned === "title" ? [text] : []);
      const evidence: Evidence[] = [];
      const add = (layer: Layer, value: string, focus?: string) => {
        if (evidence.length >= 2) return;
        const snippet = excerpt(value, terms, focus);
        if (!evidence.some(e => e.layer === layer && e.text === snippet)) evidence.push({ layer, text: snippet });
      };
      if (pinned) add("title", this.titleText(kind, id));
      const focus = refined?.focused.get(key);
      if (focus) add(focus.unit.layer, focus.unit.text, focus.clause);
      if (lex && lex.unit !== focus?.unit) add(lex.unit.layer, lex.unit.text);
      if (sem && sem.unit !== focus?.unit) add(sem.unit.layer, sem.unit.text);
      if (lex?.another && lex.another !== focus?.unit) add(lex.another.layer, lex.another.text);
      // 同名候选若只命中篇名，附上正文开头便于直接分辨版本。
      if (evidence.length === 1 && evidence[0]?.layer === "title" &&
          ((pinned === "title" && exact.size > 1) || (kind === "source" && intent?.time))) {
        const ordinal = this.tracked.get(key)?.ordinals[1];
        const body = ordinal === undefined ? undefined : this.lexical.units[ordinal];
        if (body) add(body.layer, body.text);
      }
      return { kind, id, score, mode: weak ? "weak" : lex || pinned ? "bigram" : "semantic", match, exact: !!pinned, terms, evidence };
    });
    // 模型没有很大把握时，允许给出少量线索。强命中始终排在前面，不参与强匹配或判重。
    if (hints?.size && !exact.size && (partial || hits.length < Math.min(3, limit))) {
      const strong = partial ? [] : hits;
      const candidates = [...hints].filter(([key]) => !semantic.has(key) && (partial || !fused.has(key)))
        .sort((a, b) => b[1].score - a[1].score || compareKeys(a[0], b[0]))
        .slice(0, 3 - strong.length);
      const suggested = candidates.map(([key, item]): EntityHit => {
        const { id, kind, text, layer } = item.unit;
        const terms = lexical.get(key)?.terms ?? [];
        return { id, kind, mode: "weak", match: "semantic", exact: false, score: item.score / 1000,
          terms, evidence: [{ layer, text: excerpt(text, terms) }] };
      });
      const seen = new Set(candidates.map(([key]) => key));
      const rest = partial ? hits.filter(h => !seen.has(h.kind + ":" + h.id)) : [];
      hits = [...strong, ...suggested, ...rest].slice(0, limit);
    }
    if (!hits.length && chars.length && !strict && !semanticOnly) hits = this.weakRank(chars, kind).slice(0, limit);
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

  /** 笔记向量比较的是整段主题。只碰巧共享一个短词不能推荐；接近下限时再看两边的标题。 */
  private refineAssociations(state: LibraryState, noteId: string, vectors: VectorSource, lexical: Map<string, Scored>, semantic: Map<string, Scored>): void {
    const { title, strong } = vectors.association!;
    for (const [key, item] of lexical) {
      const terms = item.terms ?? [];
      // 单个常见二元词（例如“优化”）即使两边都出现，也不单独给相似度加分。
      if (!item.confidence || (terms.length === 1 && terms[0]!.length < 4)) lexical.delete(key);
    }
    let best = 0, runnerUp = vectors.floor;
    for (const { score } of semantic.values()) {
      if (score > best) { runnerUp = Math.max(runnerUp, best); best = score; }
      else runnerUp = Math.max(runnerUp, score);
    }
    // 比最接近的候选低很多时不凑数。非常接近的重复文本也不应挤掉其余高度相关内容。
    const cutoff = Math.min(best - 0.055, strong + 0.05);
    for (const [key, item] of semantic) {
      const ordinal = this.tracked.get(key)?.ordinals[0];
      const first = ordinal === undefined ? undefined : this.lexical.units[ordinal];
      const other = title && first?.layer === "title" ? vectors.vectorOf(first) : undefined;
      const similarity = title && other && title.length === other.length ? dot(title, other) : 0;
      // 量化模型的边缘分数会随批次小幅波动。标题不足以佐证时，只为明显领先的
      // 第一名多做一次反向检查。两篇互为最近邻，才保留这个跨措辞的关联。
      const borderline = item.score < strong && similarity < 0.45;
      const reciprocal = borderline && item.score === best && best - runnerUp >= 0.02 &&
        this.reciprocalNeighbor(state, noteId, item, vectors);
      if (!lexical.has(key) && (item.score < cutoff || (borderline && !reciprocal))) {
        semantic.delete(key);
      } else if (similarity > 0.45) {
        semantic.set(key, { ...item, score: item.score + 0.15 * (similarity - 0.45) });
      }
    }
  }

  private reciprocalNeighbor(state: LibraryState, noteId: string, item: Scored, vectors: VectorSource): boolean {
    if (item.unit.layer !== "note") return false;
    const other = vectors.vectorOf(item.unit);
    const entries = vectors.entriesFor?.(state);
    if (!other || !entries) return false;
    for (const { unit, vector } of entries) {
      if (unit.kind === "source" || (unit.kind === "note" && (unit.id === noteId || unit.id === item.unit.id))) continue;
      if (vector.length === other.length && dot(vector, other) > item.score - 0.02) return false;
    }
    return true;
  }

  private exactMatches(state: LibraryState, text: string, kind?: EntityKind) {
    const keys = new Map<string, "id" | "title">();
    for (const key of this.titles.get(text) ?? []) {
      if (!kind || key.startsWith(kind + ":")) keys.set(key, "title");
    }
    if ((!kind || kind === "record") && state.records.get(text)?.valid) keys.set(`record:${text}`, "id");
    if ((!kind || kind === "source") && state.sources.has(text)) keys.set(`source:${text}`, "id");
    if ((!kind || kind === "note") && state.notes.get(text)?.trashed === false) keys.set(`note:${text}`, "id");
    return keys;
  }

  private normalized(unit: Unit): string {
    let value = this.normalizedText.get(unit);
    if (value === undefined) {
      value = normalizeSearch(unit.text).toLowerCase();
      this.normalizedText.set(unit, value);
    }
    return value;
  }

  /** 完整短语允许带标点或只含标点，也能在标识符内部找。 */
  private phraseRank(text: string, kind?: EntityKind): Map<string, Scored> {
    const matches = new Map<string, Scored>();
    for (const unit of this.lexical.units) {
      if (!unit || unit.whole === null || (kind && kind !== unit.kind)) continue;
      // 切块只影响相关性评分，不应改变带引号查询的含义。
      const field = unit.whole ? normalizeSearch(unit.whole).toLowerCase() : this.normalized(unit);
      if (!field.includes(text)) continue;
      const key = unit.kind + ":" + unit.id;
      const score = LAYER_WEIGHT[unit.layer] / (1 + unit.text.length / 500);
      if ((matches.get(key)?.score ?? 0) < score) {
        matches.set(key, { unit: unit.whole ? { ...unit, text: unit.whole } : unit, score, terms: [text], confidence: 1 });
      }
    }
    return matches;
  }

  /** BM25 按层加权；同时看已知词的稀有度、问句实际覆盖率，以及关键字是否连续。 */
  private lexicalRank(query: SearchQuery, kind?: EntityKind): Map<string, Scored> {
    if (query.strict) return this.phraseRank(query.text, kind);
    const known = query.terms.filter(term => this.lexical.df(term) > 0);
    const prefix = !known.length && query.terms.length === 1 ? query.terms[0] : undefined;
    if (prefix) known.push(...this.lexical.completions(prefix));
    if (!known.length) return new Map();
    const idfOf = new Map(known.map(term => [term, this.lexical.idf(term)]));
    const totalIdf = [...idfOf.values()].reduce((sum, value) => sum + value, 0);
    type Match = { score: number; unit: Unit; incomplete: boolean };
    const parts = query.identifier;
    const compact = parts?.join("");
    const byEntity = new Map<string, { best: Match; next?: Match; third: number; matched: Set<string> }>();
    for (const [ordinal, { score, matched }] of this.lexical.score(known)) {
      const unit = this.lexical.units[ordinal];
      if (!unit || (kind && unit.kind !== kind)) continue;
      const key = unit.kind + ":" + unit.id;
      const entry = byEntity.get(key);
      const phrase = !prefix && query.text.length > 0 && known.length > 1 && matched.size > 1 && this.normalized(unit).includes(query.text);
      const incomplete = !!(parts && compact && !matched.has(compact) && !matched.has(query.text) && !parts.every(part => matched.has(part)));
      let candidate = { score: score * LAYER_WEIGHT[unit.layer] * (phrase ? 1.55 : 1), unit, incomplete };
      if (!entry) {
        byEntity.set(key, { best: candidate, third: 0, matched });
        continue;
      }
      for (const term of matched) entry.matched.add(term);
      if (candidate.incomplete === entry.best.incomplete ? candidate.score > entry.best.score : !candidate.incomplete) {
        [candidate, entry.best] = [entry.best, candidate];
      }
      if (!entry.next || candidate.score > entry.next.score) {
        entry.third = entry.next?.score ?? 0;
        entry.next = candidate;
      } else entry.third = Math.max(entry.third, candidate.score);
    }
    const result = new Map<string, Scored>();
    for (const [key, entry] of byEntity) {
      let matchedIdf = 0;
      for (const term of entry.matched) matchedIdf += idfOf.get(term) ?? 0;
      const coverage = prefix ? 1 : matchedIdf / totalIdf;
      if (query.text && known.length >= 3 && coverage < 0.3) continue;
      const fraction = Math.min(1, entry.matched.size / query.terms.length);
      // 不能把长问句中唯一碰巧在库里出现的二元组当成全匹配。
      const only = entry.matched.values().next().value ?? "";
      const thin = entry.matched.size === 1 && (query.text
        ? query.terms.length >= 5 && /^[\p{Script=Han}]{1,2}$/u.test(only)
        : only.length < 4 && (entry.best.unit.layer !== "title" || this.lexical.df(only) > 4));
      const combined = entry.best.score + 0.3 * (entry.next?.score ?? 0) + 0.1 * entry.third;
      result.set(key, {
        score: combined * (0.4 + 0.6 * coverage) * (0.6 + 0.4 * fraction),
        unit: entry.best.unit, another: entry.next?.unit, terms: prefix ? [prefix] : [...entry.matched],
        confidence: thin || entry.best.incomplete ? 0 : Math.sqrt(fraction),
      });
    }
    return result;
  }

  /** 意思一路：对全部有向量的单位算余弦（向量已归一化，点积即余弦），过线后乘轻度层权重，按实体保留前两名。 */
  private semanticRank(state: LibraryState, vectors: VectorSource, kind?: EntityKind, hints?: Map<string, Scored>): Map<string, Scored> {
    interface TopTwo {
      firstScore: number;
      firstUnit: Unit;
      secondScore: number;
    }
    const best = new Map<string, TopTwo>();
    const visit = (unit: Unit, vector: Float32Array): void => {
      if ((kind && unit.kind !== kind) || vector.length !== vectors.query.length || !vector.length) return;
      const raw = dot(vectors.query, vector);
      if (!Number.isFinite(raw)) return;
      if (raw < vectors.floor) {
        if (hints && vectors.hintFloor !== undefined && raw >= vectors.hintFloor) {
          const key = unit.kind + ":" + unit.id;
          const prior = hints.get(key);
          // 标题和正文都接近时优先，单个长文也至多获一次加权。
          const score = raw * (unit.layer === "title" ? 1.01 : 1);
          if (!prior) hints.set(key, { unit, score });
          else if (score > prior.score) hints.set(key, { score: score + 0.01, unit, another: prior.unit });
          else if (!prior.another) hints.set(key, { ...prior, score: prior.score + 0.01, another: unit });
        }
        return;
      }
      const score = vectors.association ? raw : raw * SEMANTIC_LAYER_WEIGHT[unit.layer];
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
        score: entry.firstScore + (vectors.association ? 0 : 0.025 * second),
        unit: entry.firstUnit,
      });
    }
    return result;
  }

  /** 单字兜底：二元组和意思都没命中时，按单字找；覆盖不到查询一半汉字的不算。 */
  private weakRank(chars: readonly string[], kind?: EntityKind): EntityHit[] {
    const minimum = Math.max(1, Math.ceil(chars.length / 2));
    const byEntity = new Map<string, { score: number; matched: Set<string>; unit: Unit }>();
    for (const [ordinal, { score, matched }] of this.lexical.score(chars)) {
      const unit = this.lexical.units[ordinal];
      if (!unit || (kind && unit.kind !== kind)) continue;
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
    let records = 0, others = 0;
    return ranked.filter(([key]) => key.startsWith("record:") ? records++ < WEAK_RECORDS : others++ < WEAK_OTHERS).map(([key, entry]) => {
      const [kind, id] = splitKey(key);
      const terms = [...entry.matched].map(char => char.slice(2));
      return { kind, id, score: entry.score * 0.3, mode: "weak", match: "weak", exact: false, terms, evidence: [{ layer: entry.unit.layer, text: excerpt(entry.unit.text, terms) }] };
    });
  }
}

interface Scored {
  readonly score: number;
  readonly unit: Unit;
  readonly another?: Unit | undefined;
  readonly terms?: string[];
  /** 查询的实际覆盖度，仅用于字面一路。 */
  readonly confidence?: number;
}

/**
 * 用名次平滑两路量纲，再用各路分差修正。原本 RRF 第 1 和第 10 名只相差 15%，
 * 两个微弱命中相加很容易挤掉高相关的单路结果。向量只看超过原始门槛的部分。
 */
function fuse(query: SearchQuery, lexical: Map<string, Scored>, semantic: Map<string, Scored>,
  floor: number | undefined, semanticOnly: boolean, limit: number): Map<string, number> {
  const fused = new Map<string, number>();
  const weights = SHAPE_WEIGHTS[query.shape];
  const add = (ranked: Map<string, Scored>, byMeaning: boolean) => {
    if (!ranked.size) return;
    const sorted = [...ranked.entries()].sort((a, b) => b[1].score - a[1].score || compareKeys(a[0], b[0]));
    const base = byMeaning ? floor ?? 0 : 0;
    const peak = Math.max(byMeaning ? 0.08 : Number.EPSILON, sorted[0]![1].score - base);
    const weight = byMeaning ? weights.semantic : weights.lexical;
    const cap = Math.max(POOL, limit);
    let rank = 0;
    for (const [key, item] of sorted) {
      // 无有效字面证据时，弱命中只作为兜底；代码类输入不应混进低相似度的无关条目。
      if (!byMeaning && item.confidence === 0) continue;
      if (byMeaning && !semanticOnly && query.shape === "code" && item.score < base + 0.12 && !lexical.has(key)) continue;
      const relative = Math.max(0, (item.score - base) / peak);
      const support = byMeaning ? 1 : item.confidence ?? 1;
      const score = weight * (0.32 * RRF_K / (RRF_K + rank) + 0.68 * relative) * support;
      fused.set(key, (fused.get(key) ?? 0) + score / 100);
      if (++rank >= cap) break;
    }
  };
  add(lexical, false);
  add(semantic, true);
  return fused;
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

const EXCERPT = 90;

/** 找一个覆盖不同命中词最多的窗口。常见词重复出现，不能盖过后面的真正答案。 */
export function excerpt(text: string, terms: readonly string[], focus?: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= EXCERPT) return flat;
  const position = focus ? flat.indexOf(focus.replace(/\s+/gu, " ").trim()) : -1;
  const spans = position >= 0 ? [] : searchSpans(flat, terms, terms.length === 1);
  const counts = new Map<string, number>();
  let left = 0, best = 0, anchor = Math.max(0, position);
  for (const span of spans) {
    counts.set(span.term, (counts.get(span.term) ?? 0) + 1);
    while (left < spans.length && span.start - spans[left]!.start > EXCERPT - 40) {
      const first = spans[left++]!;
      const n = counts.get(first.term)! - 1;
      if (!n) counts.delete(first.term);
      else counts.set(first.term, n);
    }
    if (counts.size > best) {
      best = counts.size;
      anchor = spans[left]!.start;
    }
  }
  let start = Math.max(0, anchor - 30);
  if (start && /[\uDC00-\uDFFF]/u.test(flat[start]!)) start--;
  let end = Math.min(flat.length, start + EXCERPT);
  if (/[\uD800-\uDBFF]/u.test(flat[end - 1]!)) end--;
  return `${start ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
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
  const weakOnly = hits.every(hit => hit.mode === "weak");
  const records = hits.filter(hit => hit.kind === "record" && (weakOnly || hit.mode !== "weak"));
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
  let first = 0, second = 0;
  for (const [key, item] of lexical) {
    if (item.confidence === 0 || !key.startsWith("record:") || !state.records.get(key.slice(7))?.valid) continue;
    if (item.score > first) [first, second] = [item.score, first];
    else if (item.score > second) second = item.score;
  }
  return first > 0 && first >= second * CLEAR_LEAD;
}

/** 每个库一份索引（按 Library 对象挂，库关掉随之回收）。 */
const INDEXES = Symbol.for("info-spring.search-index");
const indexes: WeakMap<object, SearchIndex> = ((globalThis as Record<symbol, unknown>)[INDEXES] ??= new WeakMap<object, SearchIndex>()) as WeakMap<object, SearchIndex>;

export function searchIndexOf(owner: object): SearchIndex {
  let index = indexes.get(owner);
  if (index === undefined) indexes.set(owner, (index = new SearchIndex()));
  return index;
}
