/**
 * 读操作（操作与接口 2.1）：trees / path / read / search / prepare / note。全部直接读内存状态。
 * 每个读操作都发读取令牌（B4/B5 的输入）。
 */
import type { OutlineCard, OutlineResponse, PathEntry, PathResponse, ReadResponse, RecordView, TreesResponse } from "../../../shared/schema/api";
import { abbreviationsIn, detailSections, explainedIn, normalizeText, recordLinks, textWidth } from "../../../shared/text";
import { allRoots, childrenOf, isRoot, type LibraryState, type RecordState } from "../engine/state";
import { issueToken, type OpContext } from "./context";
import { blocksToPlainText } from "./notes";
import { writingAdvice } from "../search/advice";
import { LAYER_LABEL, searchIndexOf, type EntityHit, type SearchMode } from "../search/engine";
import { wantsVectors } from "../search/query";
import { noteVectors, queryVectors, semanticStatus, type SemanticStatus } from "../search/semantic";
import { candidateWeights, rankCandidates, type CandidateWeights } from "./search";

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

/** 进展里链接的记录，写进展之后改过（语义版本变了）或已失效的：这几行可能过时（E10）。 */
export function staleProgressLinks(state: LibraryState, record: RecordState): string[] {
  if (record.progress === null) return [];
  const versions = new Map((record.basis ?? []).map((basis) => [basis.record_id, basis.semantic_version]));
  return [...recordLinks(record.progress)].filter((id) => {
    const linked = state.records.get(id);
    if (linked === undefined || !linked.valid) return true;
    const version = versions.get(id);
    return version !== undefined && version !== linked.semantic;
  }).sort();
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
    .map((record) => ({ record_id: record.id, title: record.title, goal: record.goal, progress: record.progress, stale: staleProgressLinks(state, record), last_activity: last.get(record.id) ?? 0 }))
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
    const cost = textWidth(`${entry.title}${entry.purpose}${entry.key_points.join("")}${entry.detail}`);
    if (entries.length > 0 && used + cost > maxChars) {
      nextFrom = index;
      break;
    }
    entries.push(entry);
    used += cost;
  }
  return { root_id: input.root, entries, next_from: nextFrom, token: issueToken(ctx, entries.map((entry) => entry.record_id)) };
}

// ---- outline ----------------------------------------------------------------

/** 目录默认展开几层（根下第 1 层是子卡）。 */
export const OUTLINE_DEPTH = 2;

/** 子树里一共有几条记录（不含自己）。 */
function descendantCount(state: LibraryState, id: string, seen: Set<string> = new Set([id])): number {
  let count = 0;
  for (const child of childrenOf(state, id)) {
    if (seen.has(child.id)) continue;
    seen.add(child.id);
    count += 1 + descendantCount(state, child.id, seen);
  }
  return count;
}

/**
 * 目录（E10）：从任一条记录往下按树的顺序列卡面，只给标题和一句“这是在做什么”；
 * 超过展开深度的子树折叠成计数，要看就以那张卡为根再调一次。被取代的只留一行指向。
 */
export function outline(ctx: OpContext, input: { root: string; depth?: number }): OutlineResponse {
  const state = ctx.library.state;
  const root = state.records.get(input.root);
  const maxDepth = Math.max(1, input.depth ?? OUTLINE_DEPTH);
  const cards: OutlineCard[] = [];
  const seen = new Set<string>([input.root]);
  const visit = (id: string, depth: number): void => {
    for (const child of childrenOf(state, id)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      const children = childrenOf(state, child.id).length;
      const folded = depth === maxDepth && children > 0 ? descendantCount(state, child.id) : 0;
      cards.push({
        record_id: child.id,
        depth,
        title: child.title,
        purpose: child.valid ? child.purpose : "",
        trust: trustOf(child),
        children,
        ...(folded > 0 ? { folded } : {}),
        superseded_by: child.supersededBy,
      });
      if (depth < maxDepth) visit(child.id, depth + 1);
    }
  };
  if (root !== undefined) visit(root.id, 1);
  return {
    root_id: input.root,
    goal: root?.goal ?? null,
    progress: root?.progress ?? null,
    stale: root === undefined ? [] : staleProgressLinks(state, root),
    cards,
    token: issueToken(ctx, [...(root === undefined ? [] : [root.id]), ...cards.map((card) => card.record_id)]),
  };
}

// ---- read ------------------------------------------------------------------

export type ReadLevel = "要点" | "全文";

/** 小节编号：记录编号#第几节（从 1 数）。 */
export function sectionHandle(recordId: string, index: number): string {
  return `${recordId}#${index + 1}`;
}

function parseHandle(id: string): { recordId: string; section: number | null } {
  const match = /^(.+)#(\d+)$/u.exec(id);
  return match === null ? { recordId: id, section: null } : { recordId: match[1] ?? id, section: Number(match[2]) - 1 };
}

export function recordView(state: LibraryState, record: RecordState, includeSources: boolean, level: ReadLevel = "全文"): RecordView {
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
    ...(level === "全文"
      ? { detail: record.detail }
      : { sections: detailSections(record.detail).map((section, index) => ({ handle: sectionHandle(record.id, index), head: section.head, chars: textWidth(section.text) })) }),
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

/**
 * 读记录。level 默认“全文”（改之前要读全文）；“要点”只给卡面、关键结论和正文各节的小标题。
 * 编号写成 r180#3 时只取那一节正文，连同这条记录的要点。
 */
export function read(ctx: OpContext, input: { ids: readonly string[]; include_sources?: boolean; level?: ReadLevel }): ReadResponse {
  const state = ctx.library.state;
  const records: RecordView[] = [];
  const missing: string[] = [];
  for (const id of input.ids) {
    const { recordId, section } = parseHandle(id);
    const record = state.records.get(recordId);
    const sections = section === null || record === undefined ? [] : detailSections(record.detail);
    const picked = section === null ? undefined : sections[section];
    if (record === undefined || (section !== null && picked === undefined)) {
      missing.push(id);
      continue;
    }
    const view = recordView(state, record, input.include_sources === true, section === null ? input.level ?? "全文" : "要点");
    records.push(picked === undefined || section === null ? view : { ...view, section: { handle: sectionHandle(record.id, section), head: picked.head, text: picked.text } });
  }
  return { records, missing, token: issueToken(ctx, records.map((record) => record.record_id)) };
}

// ---- search ----------------------------------------------------------------

export interface SearchHitView {
  readonly kind: "record" | "source" | "note";
  readonly id: string;
  readonly title: string;
  /** 命中最好的那一处（片段）。 */
  readonly snippet: string;
  readonly score: number;
  /** bigram=字面命中；semantic=按意思找到；weak=字词或语义线索，不能直接当作结论。 */
  readonly mode: "bigram" | "semantic" | "weak";
  readonly match: EntityHit["match"];
  /** 只给网页高亮用，不向 Agent 返回整组分词。 */
  readonly terms?: string[];
  /** 命中在哪一层：标题、做什么、关键结论、目标与进展、正文、原文、笔记。 */
  readonly where: string;
  /** 记录所在的路径（根 → 父，标题）；原文、笔记为空。 */
  readonly path: string[];
  /** 命中的一两处：哪一层、哪段话。 */
  readonly evidence: Array<{ where: string; text: string }>;
  /** 记录命中在正文时，命中那一节的编号（如 r180#3），用 read 直接取这一节；其余为记录编号。 */
  readonly open: string;
}

export interface ClarifyView {
  readonly ask: string;
  readonly options: Array<{ kind: "record" | "source" | "note"; id: string; title: string; path: string[]; why: string }>;
}

export interface SearchResponse {
  readonly hits: SearchHitView[];
  readonly token: string;
  /** 命中全是弱匹配（含没有命中）：调用方应换词或向用户确认术语，别把“没搜到”当“库里没有”。 */
  readonly weak: boolean;
  /** 前几名分不出高下、又分在不同课题里：把候选列给用户，问是哪一个。 */
  readonly clarify?: ClarifyView;
  /** 按意思检索有没有参与（没装模型、或还在建索引时为 false，只有字面检索）。 */
  readonly semantic: boolean;
  readonly strategy: SearchMode;
  readonly index?: Pick<SemanticStatus, "state" | "pending">;
  readonly hint?: string;
}

function titleOf(state: LibraryState, kind: "record" | "source" | "note", id: string): string {
  if (kind === "record") return state.records.get(id)?.title ?? "";
  if (kind === "source") return state.sources.get(id)?.locator ?? "";
  return state.notes.get(id)?.title ?? "";
}

/** 片段对小节时比的长度：够长才不会在几节里都出现。 */
const PIECE = 12;

/**
 * 正文命中的片段落在哪一节。片段是压平空白、可能带省略号的摘录，命中词在第 30 字附近（excerpt），
 * 所以从命中处往两边取一小段去各节里找，先找到的那节就是。
 */
function openHandle(state: LibraryState, hit: { kind: string; id: string; evidence: ReadonlyArray<{ layer: string; text: string }> }): string {
  const first = hit.evidence[0];
  const record = hit.kind === "record" ? state.records.get(hit.id) : undefined;
  if (record === undefined || first === undefined || first.layer !== "detail") return hit.id;
  const flat = (text: string): string => text.replace(/\s+/gu, " ").trim();
  const sections = detailSections(record.detail).map((section) => flat(section.text));
  const core = Array.from(first.text.replace(/^…|…$/gu, ""));
  const anchor = first.text.startsWith("…") ? 30 : 0;
  const offsets = core.slice(0, Math.max(1, core.length - PIECE + 1)).map((_, offset) => offset).sort((left, right) => Math.abs(left - anchor) - Math.abs(right - anchor));
  for (const offset of offsets) {
    const piece = core.slice(offset, offset + PIECE).join("");
    const index = sections.findIndex((section) => section.includes(piece));
    if (index >= 0) return sectionHandle(hit.id, index);
  }
  return hit.id;
}

function pathTitles(state: LibraryState, kind: "record" | "source" | "note", id: string): string[] {
  if (kind !== "record") return [];
  return pathTo(state, id).slice(0, -1).map((ancestor) => state.records.get(ancestor)?.title ?? ancestor);
}

function hitView(state: LibraryState, hit: EntityHit, web: boolean): SearchHitView {
  const evidence = hit.evidence.map(item => ({
    where: hit.kind === "source" && item.layer === "title" ? "出处" : LAYER_LABEL[item.layer], text: item.text,
  }));
  return {
    kind: hit.kind, id: hit.id, title: titleOf(state, hit.kind, hit.id),
    snippet: evidence[0]?.text ?? "", score: hit.score, mode: hit.mode, match: hit.match,
    where: evidence[0]?.where ?? "", path: pathTitles(state, hit.kind, hit.id), evidence, open: openHandle(state, hit),
    ...(web ? { terms: hit.terms.slice(0, 48) } : {}),
  };
}

/** 关联面板只读已保存内容，不创建链接或事件。 */
export function relatedToNote(ctx: OpContext, id: string) {
  const { library } = ctx;
  const note = library.state.notes.get(id);
  if (!note || note.trashed) return { ok: false, error: { code: "NOT_FOUND", reason: "笔记不存在或已移到回收站" } };
  const vectors = noteVectors(library, id);
  const hits = searchIndexOf(library).related(library.state, id, vectors, 10);
  const status = semanticStatus(library);
  return {
    hits: hits.map(hit => hitView(library.state, hit, true)),
    semantic: !!vectors, index: { state: status.state, pending: status.pending },
  };
}

/** 分层混合检索。关键词和带引号的完整短语都不启动查询编码。 */
export function search(ctx: OpContext, input: { query: string; mode?: SearchMode; kind?: EntityHit["kind"]; limit?: number }): SearchResponse {
  const state = ctx.library.state;
  const vectors = wantsVectors(input.query, input.mode) ? queryVectors(ctx.library, input.query) : null;
  const strategy = vectors ? input.mode ?? "hybrid" : "keyword";
  const outcome = searchIndexOf(ctx.library).search(state, input.query, { limit: input.limit ?? 20, kind: input.kind, mode: strategy, vectors });
  const hits = outcome.hits.map(hit => hitView(state, hit, ctx.entry === "web"));
  const status = semanticStatus(ctx.library);
  const meta = { strategy, semantic: vectors !== null, ...(ctx.entry === "web" ? { index: { state: status.state, pending: status.pending } } : {}) };
  const weak = hits.every((hit) => hit.mode === "weak");
  const token = issueToken(ctx, hits.filter((hit) => hit.kind === "record").map((hit) => hit.id));
  if (hits.length === 0) {
    return { hits, token, weak, ...meta, hint: "没有命中不代表库里没有，也可能只是术语不同（例如“单例”对“单实验”）。先换关键词或向用户确认术语；仍找不到时，说明本次检索未找到相关记录。" };
  }
  const clarify: ClarifyView | undefined =
    outcome.clarify === null
      ? undefined
      : {
          ask: "你要找的是哪一个？",
          options: outcome.clarify.map((option) => {
            const hit = hits.find((item) => item.kind === option.kind && item.id === option.id);
            return { kind: option.kind, id: option.id, title: hit?.title ?? "", path: hit?.path ?? [], why: hit === undefined ? "" : `${hit.where}：${hit.snippet}` };
          }),
        };
  if (weak) return { hits, token, weak, ...meta, ...(clarify ? { clarify } : {}), hint: "以下全是弱匹配，只能作为字词或语义线索。请换更准的词，或先向用户确认术语。" };
  if (clarify !== undefined) {
    return { hits, token, weak, ...meta, clarify, hint: "前几条分不出高下，且分在不同课题里：把 clarify 里的候选（标题、所在课题、命中的那句）列给用户，问是哪一个；不要自己挑一个当答案。" };
  }
  if (hits.every((hit) => hit.mode !== "bigram")) {
    return { hits, token, weak, ...meta, hint: "以下是按意思找到的，也可能只是相近的话题，请先向用户确认。" };
  }
  return { hits, token, weak, ...meta };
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
  /** 写法上不利于以后搜到的地方（只提醒，不拒绝）。 */
  readonly advice: string[];
  readonly token: string;
}

/**
 * 归档前的准备：前 5 个候选父节点（P1）、标题相同的已有记录（C8）、还没解释过的缩写（C13）。
 * exclude 只给留一法用（T-42：把这条记录和它的子树当作还不存在）。
 */
export function prepareFor(state: LibraryState, input: { title: string; purpose: string; key_points: readonly string[] }, weights: CandidateWeights, exclude: ReadonlySet<string> = new Set()): Omit<PrepareResult, "token" | "advice"> {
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
  return { ...result, advice: writingAdvice(input), token: issueToken(ctx, [...result.candidates.map((candidate) => candidate.record_id), ...result.duplicates]) };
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
