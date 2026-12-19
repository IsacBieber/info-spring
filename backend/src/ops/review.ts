/**
 * 复核（操作与接口 2.3；规则总表 F1–F12；待解算法问题 P6）。
 *
 * - 清单（F1）：从根可达的有效记录 + 游离记录，先序（先父后子）。被取代的不查，但要穿过它。
 * - 查过（F2、F3、E4）：当前内容版本已有复核判断，或这一版是评审接受的复核改动（S5）。
 * - 分块（P6）：从先序里第一条未查的开始，按顺序装到再装一条就超预算为止。
 *   代价 = 块内每条的全文（含原文）+ 块外祖先的摘要（每个只算一次）。
 */
import { REVIEW_GOALS, type ReviewGoal } from "../../../shared/schema/events";
import { JudgmentInputSchema, ReviewSubmitSchema, type ErrorDetail, type JudgmentInput, type ProposalInput } from "../../../shared/schema/requests";
import { findQuote, sentenceSpans, textWidth } from "../../../shared/text";
import { allRoots, childrenOf, isRoot, type KeyPoint, type LibraryState, type RecordState } from "../engine/state";
import type { RunRow } from "../persist/ledger";
import { errorDetail } from "../rules/registry";
import { issueToken, type OpContext } from "./context";
import { submitProposals } from "./propose";
import { autoApplyProposals } from "./queue";
import { writingAdvice } from "../search/advice";
import { searchIndexOf } from "../search/engine";
import { recordVectors } from "../search/semantic";

function scopeOf(run: RunRow): readonly string[] | "全库" {
  return run.scope === "全库" ? "全库" : (JSON.parse(run.scope) as string[]);
}

/** F1：要查的清单，先序。 */
export function checklist(state: LibraryState, scope: readonly string[] | "全库" = "全库"): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (start: string): void => {
    const stack = [start];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      if (state.records.get(id)?.valid === true) ordered.push(id);
      const children = childrenOf(state, id);
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]?.id ?? "");
    }
  };
  const starts = scope === "全库" ? [...state.records.values()].filter(isRoot).map((record) => record.id).sort() : scope;
  for (const root of starts) visit(root);
  if (scope === "全库" && seen.size < state.records.size) {
    // 游离记录：从它所在的最高一级开始先序展开
    const rootIds = allRoots(state);
    for (const record of [...state.records.values()].sort((left, right) => (left.id < right.id ? -1 : 1))) {
      if (seen.has(record.id) || rootIds.get(record.id) !== null) continue;
      let top = record;
      for (let parent = state.records.get(top.parent ?? ""); parent !== undefined && !seen.has(parent.id); parent = state.records.get(parent.parent ?? "")) top = parent;
      visit(top.id);
    }
  }
  return ordered;
}

export interface RunView {
  readonly run_id: string;
  readonly scope: readonly string[] | "全库";
  readonly base_seq: number;
  readonly finished: boolean;
  readonly resumed: boolean;
  readonly goals: readonly ReviewGoal[];
}

/** 这一轮的目标（旧的复核没写，按“可信”）。 */
export function goalsOf(state: LibraryState, runId: string): ReviewGoal[] {
  const goals = state.review.runs.get(runId)?.payload.goals;
  return goals === undefined || goals.length === 0 ? ["可信"] : [...goals];
}

/** 好读成体系的单位：范围里的每棵树（全库时还有游离记录所在的最高一级）。 */
function treeUnits(state: LibraryState, list: string[]): string[] {
  const inList = new Set(list);
  return list.filter((id) => {
    const parent = state.records.get(id)?.parent ?? null;
    return parent === null || !inList.has(parent);
  });
}

/** 进度只关心是否有更新。未读过的树无需展开，遇到首个更新就停止。 */
function treeChanged(state: LibraryState, root: string, seen: number | undefined): boolean {
  if (seen === undefined) return true;
  const stack = [root];
  const visited = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const record = state.records.get(id);
    if (!record?.valid) continue;
    if (record.lastSeq > seen) return true;
    for (const child of state.children.get(id)) stack.push(child);
  }
  return false;
}

/** 同一次读取的三个目标共用先序清单。查过与否跨轮有效，只看当前库和目标。 */
function progressFor(state: LibraryState, list: string[], goal: ReviewGoal) {
  const units = goal === "好读成体系" ? treeUnits(state, list) : list;
  const seen = state.review.seen.get(goal);
  const remaining = units.filter((id) => {
    if (goal === "可信") return state.records.get(id)?.checked !== true;
    if (goal === "好找") return (seen?.get(id) ?? -1) < (state.records.get(id)?.lastSeq ?? 0);
    return treeChanged(state, id, seen?.get(id));
  });
  return { goal, checked: units.length - remaining.length, total: units.length, remaining };
}

function runProgress(state: LibraryState, run: RunRow) {
  const list = checklist(state, scopeOf(run));
  return goalsOf(state, run.run_id).map((goal) => progressFor(state, list, goal));
}

/** 时间线只需计数。同一范围内，同一目标的进度跨轮共享；是否结束仍逐轮取。
 * 按范围分组及时释放清单，不把每一轮的未读记录全留在内存，也不跨请求复用。
 */
export function runSummaries(ctx: OpContext) {
  type Counts = { goal: ReviewGoal; checked: number; total: number };
  const summaries = new Map<string, { finished: boolean; goals: Counts[] }>();
  const scopes = new Map<string, RunRow[]>();
  const state = ctx.library.state;
  for (const run of ctx.library.ledger.reviewRuns()) {
    if (!state.review.runs.has(run.run_id)) continue;
    const group = scopes.get(run.scope) ?? [];
    group.push(run);
    scopes.set(run.scope, group);
  }
  for (const group of scopes.values()) {
    const list = checklist(state, scopeOf(group[0]!));
    const counts = new Map<ReviewGoal, Counts>();
    for (const run of group) {
      const goals = goalsOf(state, run.run_id).map(goal => {
        let summary = counts.get(goal);
        if (!summary) {
          const { checked, total } = progressFor(state, list, goal);
          summary = { goal, checked, total };
          counts.set(goal, summary);
        }
        return { ...summary };
      });
      summaries.set(run.run_id, { finished: run.finished_seq !== null, goals });
    }
  }
  return summaries;
}

/** 各目标允许提的改动（F14）。 */
const ALLOWED_OPS: Readonly<Record<ReviewGoal, ReadonlySet<string> | null>> = {
  可信: null, // 全部
  好找: new Set(["revise"]),
  好读成体系: new Set(["move", "create", "supersede", "relate", "unrelate"]),
};

/** 好找只能改文字：标题、做什么、正文、某条结论的文字；不能增删结论、不能改依据。 */
function textAspect(aspect: string): boolean {
  return aspect === "title" || aspect === "purpose" || aspect === "detail" || /^key:[^:]+$/u.test(aspect);
}

function opOutsideGoal(goal: ReviewGoal, proposal: ProposalInput): boolean {
  const allowed = ALLOWED_OPS[goal];
  if (allowed === null) return false;
  const op = proposal.op as { op: string; aspect?: string };
  if (!allowed.has(op.op)) return true;
  return goal === "好找" && !textAspect(op.aspect ?? "");
}

export type StartResult = { readonly ok: true; readonly run: RunView; readonly entry?: { roots: string[]; orphans: string[] } } | { readonly ok: false; readonly run?: undefined; readonly errors: ErrorDetail[] };

/** review start：有未结束的就接着它（F4），否则新开一次。 */
export function start(ctx: OpContext, scope: readonly string[] | "全库" = "全库", goals: readonly ReviewGoal[] = REVIEW_GOALS): StartResult {
  const { library } = ctx;
  const active = library.ledger.activeRun();
  if (active !== null) return { ok: true, run: { run_id: active.run_id, scope: scopeOf(active), base_seq: active.base_seq, finished: false, resumed: true, goals: goalsOf(library.state, active.run_id) } };
  if (scope !== "全库") {
    const missing = scope.filter((id) => !library.state.records.has(id));
    if (missing.length > 0) return { ok: false, errors: [errorDetail("NOT_FOUND", "scope", { records: missing })] };
  }
  const runId = `run_${library.nextRunSequence()}`;
  const baseSeq = library.state.seq;
  // 目标按固定顺序做：可信 → 好找 → 好读成体系（F13）
  const ordered = REVIEW_GOALS.filter((goal) => goals.includes(goal));
  library.write([{ type: "run_started", actor: ctx.actor, at: ctx.at, payload: { run_id: runId, scope: scope === "全库" ? "全库" : [...scope], base_seq: baseSeq, goals: ordered } }], {
    extra: (stored) => library.ledger.createRun({ runId, scope: scope === "全库" ? "全库" : JSON.stringify(scope), baseSeq, startedSeq: stored[0]?.seq ?? baseSeq }),
  });
  const list = checklist(library.state, scope);
  const roots = list.filter((id) => {
    const record = library.state.records.get(id);
    return record !== undefined && isRoot(record);
  });
  const rootIds = allRoots(library.state);
  const orphans = list.filter((id) => rootIds.get(id) === null);
  return { ok: true, run: { run_id: runId, scope, base_seq: baseSeq, finished: false, resumed: false, goals: ordered }, entry: { roots, orphans } };
}

export interface BlockRecord {
  readonly record_id: string;
  readonly title: string;
  readonly purpose: string;
  readonly key_points: Array<{ kp_id: string; text: string; cite: { source_id: string; quote: string } | null }>;
  readonly detail: string;
  readonly goal: string | null;
  readonly progress: string | null;
  readonly content_version: number;
  readonly sources: Array<{ source_id: string; locator: string; text: string }>;
  readonly uncited_sentences: Array<{ source_id: string; sentence_no: number; text: string }>;
}

export interface Summary {
  readonly record_id: string;
  readonly title: string;
  readonly key_points: string[];
  /** 本轮已交的判断（远处上文的“新鲜结论”）。 */
  readonly judged_this_run: string | null;
}

export interface BlockResult {
  readonly run_id: string;
  readonly block: BlockRecord[];
  readonly ancestor_summaries: Summary[];
  readonly related_summaries: Summary[];
  readonly token: string;
  /** 本轮所有目标里还没查的单位数（不含这一块）。 */
  readonly remaining: number;
  readonly done: boolean;
  /** 这一块属于哪个目标；全查完是 null。 */
  readonly goal: ReviewGoal | null;
  /** 这个目标这一块要交什么。 */
  readonly how: string;
  /** 好找：每条记录写法上的问题（和归档时 prepare 的提醒同一套标准）。 */
  readonly advice?: Record<string, string[]>;
  /** 好读成体系：这一棵树的提纲（先序）。 */
  readonly outline?: OutlineNode[];
  /** 好读成体系：别的树里和这棵树的节点可能重复的记录。 */
  readonly similar?: SimilarRecord[];
}

export interface OutlineNode {
  readonly record_id: string;
  readonly parent: string | null;
  readonly depth: number;
  readonly title: string;
  readonly purpose: string;
  readonly key_points: string[];
  readonly children: number;
}

export interface SimilarRecord {
  /** 这棵树里的节点。 */
  readonly record_id: string;
  /** 别的树里可能和它重复的记录。 */
  readonly like: string;
  readonly like_title: string;
  readonly like_path: string[];
}

const HOW: Readonly<Record<ReviewGoal, string>> = {
  可信: "对照原文逐条判断，在 judgments 里交；要改的在 proposals 里提（附原文引文）。",
  好找: "看每条记录是否看得懂、搜得到（参照 advice）；要改的用 revise 只改文字、意思不变；这一块的记录全放进 seen。",
  好读成体系: "看这棵树的分组和顺序是否按实际用途、有没有和别的树重复（参照 similar）；要改的用 move、create、supersede、relate；树根放进 seen。",
};

/** R7（F5 的“原文 → 记录”方向）：原文里没被这条记录的任何关键结论引用的句子，句号从 1 起。 */
export function uncitedSentences(keyPoints: readonly KeyPoint[], sources: ReadonlyArray<{ source_id: string; text: string }>): BlockRecord["uncited_sentences"] {
  return sources.flatMap((source) => {
    const ranges = keyPoints.flatMap((keyPoint) => {
      if (keyPoint.cite?.source_id !== source.source_id) return [];
      const found = findQuote(source.text, keyPoint.cite.quote);
      return found.kind === "found" ? [{ start: found.originalStart, end: found.originalEnd }] : [];
    });
    return sentenceSpans(source.text).flatMap((sentence, index) =>
      ranges.some((range) => range.start < sentence.end && sentence.start < range.end) ? [] : [{ source_id: source.source_id, sentence_no: index + 1, text: sentence.text }],
    );
  });
}

function blockRecord(state: LibraryState, record: RecordState, withSources = true): BlockRecord {
  const sources = !withSources ? [] : [...new Set(record.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))].flatMap((id) => {
    const source = state.sources.get(id);
    return source === undefined ? [] : [{ source_id: id, locator: source.locator, text: source.text }];
  });
  return {
    record_id: record.id,
    title: record.title,
    purpose: record.purpose,
    key_points: record.keyPoints.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, cite: keyPoint.cite ?? null })),
    detail: record.detail,
    goal: record.goal,
    progress: record.progress,
    content_version: record.content,
    sources,
    uncited_sentences: uncitedSentences(record.keyPoints, sources),
  };
}

function judgedThisRun(state: LibraryState, runId: string, record: RecordState): string | null {
  // 本轮的判断记在 S2 上：判断针对当前内容版本、且是在这轮里交的
  if (record.verdict === null || record.judgedVersion !== record.content) return null;
  const run = state.review.runs.get(runId);
  return run !== undefined && record.lastJudged > run.seq ? record.verdict : null;
}

function summarise(state: LibraryState, runId: string, record: RecordState): Summary {
  return { record_id: record.id, title: record.title, key_points: record.keyPoints.map((keyPoint) => keyPoint.text), judged_this_run: judgedThisRun(state, runId, record) };
}

function fullCost(record: BlockRecord): number {
  const own = [record.title, record.purpose, record.detail, record.goal ?? "", record.progress ?? "", ...record.key_points.map((keyPoint) => keyPoint.text)].join("");
  return textWidth(own) + record.sources.reduce((sum, source) => sum + textWidth(source.text), 0);
}

function ancestorsOf(state: LibraryState, recordId: string): string[] {
  const result: string[] = [];
  const seen = new Set([recordId]);
  for (let cursor = state.records.get(recordId)?.parent ?? null; cursor !== null && !seen.has(cursor); cursor = state.records.get(cursor)?.parent ?? null) {
    seen.add(cursor);
    result.push(cursor);
  }
  return result;
}

/**
 * P6：块是先序里连续的一段未查记录时，从第一条开始装到再装一条就超预算为止，块数最少。
 * 单独一条就超预算时，这一块只放它。
 */
export function planBlock(order: readonly string[], full: (id: string) => number, ancestors: (id: string) => readonly string[], summary: (id: string) => number, budget: number): string[] {
  const block: string[] = [];
  const inBlock = new Set<string>();
  const summarised = new Set<string>();
  let cost = 0;
  for (const id of order) {
    let delta = full(id);
    if (summarised.has(id)) delta -= summary(id);
    const fresh = ancestors(id).filter((ancestor) => !inBlock.has(ancestor) && !summarised.has(ancestor));
    delta += fresh.reduce((sum, ancestor) => sum + summary(ancestor), 0);
    if (block.length > 0 && cost + delta > budget) break;
    block.push(id);
    inBlock.add(id);
    summarised.delete(id);
    for (const ancestor of fresh) summarised.add(ancestor);
    cost += delta;
  }
  return block;
}

/** review next：取下一块。按本轮目标的顺序，先做完一个目标再做下一个（F13）。 */
export function next(ctx: OpContext, runId: string, budget = 20_000): BlockResult | { ok: false; errors: ErrorDetail[] } {
  const state = ctx.library.state;
  const run = ctx.library.ledger.getRun(runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const progress = runProgress(state, run);
  const current = progress.find(item => item.remaining.length > 0);
  if (current === undefined) {
    return { run_id: runId, block: [], ancestor_summaries: [], related_summaries: [], token: issueToken(ctx, []), remaining: 0, done: true, goal: null, how: "全部查完，调 review_finish。" };
  }
  const { goal, remaining: order } = current;
  const totalRemaining = progress.reduce((sum, item) => sum + item.remaining.length, 0);
  if (goal === "好读成体系") return nextTree(ctx, runId, order[0]!, totalRemaining);
  const withSources = goal === "可信";
  const records = new Map<string, BlockRecord>();
  const recordOf = (id: string): BlockRecord | null => {
    const record = state.records.get(id);
    if (record === undefined) return null;
    if (!records.has(id)) records.set(id, blockRecord(state, record, withSources));
    return records.get(id) ?? null;
  };
  const summaryOf = (id: string): Summary | null => {
    const record = state.records.get(id);
    return record === undefined ? null : summarise(state, runId, record);
  };
  const ids = planBlock(
    order,
    (id) => {
      const record = recordOf(id);
      return record === null ? 0 : fullCost(record);
    },
    (id) => ancestorsOf(state, id),
    (id) => {
      const summary = summaryOf(id);
      return summary === null ? 0 : textWidth(summary.title + summary.key_points.join(""));
    },
    budget,
  );
  const inBlock = new Set(ids);
  const ancestors = [...new Set(ids.flatMap((id) => ancestorsOf(state, id)))].filter((id) => !inBlock.has(id));
  const related = new Set<string>();
  for (const id of ids) {
    for (const relationId of state.relationsOf.get(id)) {
      const relation = state.relations.get(relationId);
      if (relation !== undefined) related.add(relation.from === id ? relation.to : relation.from);
    }
  }
  for (const id of [...inBlock, ...ancestors]) related.delete(id);
  const remaining = totalRemaining - ids.length;
  const advice =
    goal !== "好找"
      ? undefined
      : Object.fromEntries(
          ids.flatMap((id) => {
            const record = state.records.get(id);
            if (record === undefined) return [];
            const items = writingAdvice({ title: record.title, purpose: record.purpose, key_points: record.keyPoints.map((keyPoint) => keyPoint.text), detail: record.detail });
            return items.length === 0 ? [] : [[id, items]];
          }),
        );
  return {
    run_id: runId,
    block: ids.flatMap((id) => recordOf(id) ?? []),
    ancestor_summaries: ancestors.flatMap((id) => summaryOf(id) ?? []),
    related_summaries: [...related].sort().flatMap((id) => summaryOf(id) ?? []),
    token: issueToken(ctx, [...ids, ...ancestors, ...related]),
    remaining,
    done: remaining === 0,
    goal,
    how: HOW[goal],
    ...(advice === undefined ? {} : { advice }),
  };
}

/** 好读成体系的一块：一整棵树的提纲，加上别的树里可能重复的记录。 */
function nextTree(ctx: OpContext, runId: string, rootId: string, totalRemaining: number): BlockResult {
  const state = ctx.library.state;
  const outline: OutlineNode[] = [];
  const visit = (id: string, depth: number): void => {
    const record = state.records.get(id);
    if (record === undefined || !record.valid) return;
    const children = childrenOf(state, id).filter((child) => child.valid);
    outline.push({ record_id: id, parent: record.parent, depth, title: record.title, purpose: record.purpose, key_points: record.keyPoints.map((keyPoint) => keyPoint.text), children: children.length });
    for (const child of children) visit(child.id, depth + 1);
  };
  visit(rootId, 0);
  const inTree = new Set(outline.map((node) => node.record_id));
  const similar: SimilarRecord[] = [];
  const index = searchIndexOf(ctx.library);
  const searchLimit = Math.min(inTree.size + 6, 30);
  for (const node of outline) {
    if (similar.length >= SIMILAR_MAX) break;
    // 只用字面检索与库里已有的向量（复核在后台跑，不等按意思检索的查询向量）；取别的树里排前两名的
    const vectors = recordVectors(ctx.library, node.record_id);
    const hits = index
      .search(state, `${node.title} ${node.purpose}`, { limit: searchLimit, vectors })
      .hits.filter((hit) => hit.kind === "record" && (hit.mode === "bigram" || hit.mode === "semantic") && !inTree.has(hit.id));
    for (const hit of hits.slice(0, 2)) {
      if (similar.length >= SIMILAR_MAX) break;
      const like = state.records.get(hit.id);
      if (like === undefined) continue;
      similar.push({ record_id: node.record_id, like: hit.id, like_title: like.title, like_path: ancestorsOf(state, hit.id).reverse().map((id) => state.records.get(id)?.title ?? id) });
    }
  }
  const remaining = totalRemaining - 1;
  return {
    run_id: runId,
    block: [],
    ancestor_summaries: [],
    related_summaries: [],
    token: issueToken(ctx, [...inTree, ...similar.map((item) => item.like)]),
    remaining,
    done: remaining === 0,
    goal: "好读成体系",
    how: HOW["好读成体系"],
    outline,
    similar,
  };
}

const SIMILAR_MAX = 20;

/** review go：单独看一条记录（它的全文 + 父和子的全文 + 更远祖先的摘要）。 */
export function go(ctx: OpContext, recordId: string, runId = ""): { record: BlockRecord | null; nearby: BlockRecord[]; distant: Summary[]; token: string } {
  const state = ctx.library.state;
  const record = state.records.get(recordId);
  if (record === undefined) return { record: null, nearby: [], distant: [], token: issueToken(ctx, []) };
  const parent = record.parent === null ? undefined : state.records.get(record.parent);
  const nearby = [...(parent === undefined ? [] : [parent]), ...childrenOf(state, recordId)].map((item) => blockRecord(state, item));
  const distant = (parent === undefined ? [] : ancestorsOf(state, parent.id)).flatMap((id) => {
    const ancestor = state.records.get(id);
    return ancestor === undefined ? [] : [summarise(state, runId, ancestor)];
  });
  return { record: blockRecord(state, record), nearby, distant, token: issueToken(ctx, [recordId, ...nearby.map((item) => item.record_id), ...distant.map((item) => item.record_id)]) };
}

/** F5–F7、F12：一条复核判断的验收。 */
function checkJudgment(ctx: OpContext, judgment: JudgmentInput, reads: ReadonlyMap<string, number>, index: number): ErrorDetail[] {
  const state = ctx.library.state;
  const at = `judgments[${index}]`;
  const record = state.records.get(judgment.record_id);
  if (record === undefined) return [errorDetail("NOT_FOUND", at, { record: judgment.record_id })];
  if (!record.valid) return [errorDetail("TARGET_SUPERSEDED", at, { record: judgment.record_id })];
  if (!reads.has(record.id)) return [errorDetail("NOT_READ", at, { record: record.id })];
  // F12：判断的那条记录必须带当前语义版本的读取令牌；判断针对的是当前内容版本
  if (reads.get(record.id) !== record.semantic || judgment.content_version !== record.content) return [errorDetail("STALE_READ", at, { record: record.id })];
  // F6：写这一版的模型，不能给这一版做复核判断
  // F6：同一个窗口（同一段上下文）不能复核自己写的这一版；作者没带窗口编号就分不出来，不限制
  if (record.contentAuthor.includes("#") && record.contentAuthor === ctx.actor) return [errorDetail("SAME_WINDOW", at, { record: record.id })];
  const errors: ErrorDetail[] = [];
  const missing = record.keyPoints.filter((keyPoint) => !judgment.key_points.some((entry) => entry.kp_id === keyPoint.kp_id));
  if (missing.length > 0) errors.push(errorDetail("AUDIT_INCOMPLETE", `${at}.key_points`, { missing: missing.map((keyPoint) => keyPoint.kp_id) }));
  judgment.key_points.forEach((entry, entryIndex) => {
    if (entry.cite === null) return;
    const text = state.sources.get(entry.cite.source_id)?.text;
    if (text === undefined) {
      errors.push(errorDetail("NOT_FOUND", `${at}.key_points[${entryIndex}].cite`, { source: entry.cite.source_id }));
      return;
    }
    const found = findQuote(text, entry.cite.quote);
    if (found.kind === "not_found") errors.push(errorDetail("QUOTE_NOT_FOUND", `${at}.key_points[${entryIndex}].cite`, { nearest: found.nearestSentence }));
    if (found.kind === "ambiguous") errors.push(errorDetail("QUOTE_AMBIGUOUS", `${at}.key_points[${entryIndex}].cite`, { occurrences: found.count }));
  });
  const provided = new Set(judgment.uncited.map((entry) => entry.sentence_no));
  const uncovered = blockRecord(state, record).uncited_sentences.filter((sentence) => !provided.has(sentence.sentence_no));
  if (uncovered.length > 0) errors.push(errorDetail("AUDIT_INCOMPLETE", `${at}.uncited`, { missing_sentences: uncovered.map((sentence) => ({ source_id: sentence.source_id, sentence_no: sentence.sentence_no })) }));
  return errors;
}

export interface SubmitResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly warnings: readonly ErrorDetail[];
  readonly accepted: string[];
  readonly proposals: string[];
  readonly auto_applied: string[];
  readonly next?: ReturnType<typeof next>;
}

/** review submit：交回这一块的判断和改动；可同时取下一块。 */
export function submit(ctx: OpContext, raw: unknown, budget = 20_000): SubmitResult {
  const { library } = ctx;
  const failure = (errors: readonly ErrorDetail[]): SubmitResult => ({ ok: false, errors, warnings: [], accepted: [], proposals: [], auto_applied: [] });
  const parsed = ReviewSubmitSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return failure([errorDetail("FORMAT_INVALID", issue?.path.join(".") || "request", { detail: issue?.message ?? "结构不对" })]);
  }
  const input = parsed.data;
  const run = library.ledger.getRun(input.run_id);
  if (run === null || run.finished_seq !== null) return failure([errorDetail("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })]);
  const reads = new Map<string, number>();
  for (const token of input.tokens) {
    const tokenReads = library.tokenReads(token);
    if (tokenReads === null) return failure([errorDetail("NOT_READ", "tokens", { token, detail: "令牌不认识（可能是服务重启过）" })]);
    for (const read of tokenReads) reads.set(read.record_id, read.semantic_version);
  }
  const runGoals = goalsOf(library.state, input.run_id);
  // 已指明目标且不提交 seen 时，不需要枚举本轮范围。
  let list: string[] | undefined;
  const records = () => list ??= checklist(library.state, scopeOf(run));
  const goal = input.goal ?? runGoals.find(item => progressFor(library.state, records(), item).remaining.length > 0) ?? runGoals[0] ?? "可信";
  if (!runGoals.includes(goal)) return failure([errorDetail("FORMAT_INVALID", "goal", { detail: `这一轮的目标是 ${runGoals.join("、")}，没有“${goal}”` })]);
  // 可信交判断；好找、好读成体系交“看过”（F13）
  if (goal !== "可信" && input.judgments.length > 0) return failure([errorDetail("FORMAT_INVALID", "judgments", { detail: `“${goal}”目标不交判断，把看过的放进 seen` })]);
  if (goal === "可信" && input.seen.length > 0) return failure([errorDetail("FORMAT_INVALID", "seen", { detail: "“可信”目标交 judgments，不用 seen" })]);
  const errors = input.judgments.flatMap((judgment, index) => checkJudgment(ctx, JudgmentInputSchema.parse(judgment), reads, index));
  const units = new Set(input.seen.length === 0 ? [] : goal === "好读成体系" ? treeUnits(library.state, records()) : records());
  input.seen.forEach((id, index) => {
    if (!units.has(id)) errors.push(errorDetail("FORMAT_INVALID", `seen[${index}]`, { detail: `${id} 不是本轮“${goal}”要查的${goal === "好读成体系" ? "树" : "记录"}` }));
    else if (!reads.has(id)) errors.push(errorDetail("NOT_READ", `seen[${index}]`, { record: id }));
  });
  // F14：各目标只能提自己范围内的改动
  input.proposals.forEach((proposal, index) => {
    if (opOutsideGoal(goal, proposal)) errors.push(errorDetail("REVIEW_OP_NOT_IN_GOAL", `proposals[${index}].op`, { goal, op: (proposal.op as { op: string }).op }));
  });
  if (errors.length > 0) return failure(errors);
  const proposals = submitProposals({ library, runId: input.run_id, tokenReads: reads, actor: ctx.actor, at: ctx.at, proposals: input.proposals, goal });
  if (proposals.errors.length > 0) return failure(proposals.errors);
  let autoApplied: string[] = [];
  library.atomically(() => {
    const primary = [
      ...input.judgments.map((judgment) => ({
        type: "judgment_recorded" as const,
        actor: ctx.actor,
        at: ctx.at,
        payload: {
          record_id: judgment.record_id,
          content_version: judgment.content_version,
          run_id: input.run_id,
          verdict: judgment.verdict,
          key_points: judgment.key_points.map((entry) => ({ kp_id: entry.kp_id, cite: entry.cite, verdict: entry.verdict })),
          uncited: judgment.uncited,
          note: judgment.note ?? "",
        },
      })),
      ...proposals.events,
    ];
    if (primary.length > 0) {
      library.write(primary, {
        // 判断读的是那条记录的当前版本、改的是它的可信状态：撤回时它要跟着那条记录走（G18）
        extra: (stored) => {
          for (const event of stored) {
            if (event.type !== "judgment_recorded") continue;
            const id = String(event.payload["record_id"] ?? "");
            library.ledger.saveRwset(event.seq, [id], [id]);
          }
        },
      });
    }
    if (goal !== "可信" && proposals.ids.length > 0 && library.ledger.getSetting("review_auto_apply") !== "off") {
      autoApplied = autoApplyProposals(ctx, proposals.ids);
    }
    // seen 必须写在自动生效事件之后，避免自动生效推高 lastSeq 让同一单位又变回“未查”
    if (input.seen.length > 0) {
      library.write([{ type: "review_seen" as const, actor: ctx.actor, at: ctx.at, payload: { run_id: input.run_id, goal, ids: [...new Set(input.seen)] } }]);
    }
  });
  const result: SubmitResult = {
    ok: true,
    errors: [],
    warnings: proposals.warnings,
    accepted: input.judgments.map((judgment) => judgment.record_id),
    proposals: proposals.ids,
    auto_applied: autoApplied,
  };
  return input.next ? { ...result, next: next(ctx, input.run_id, budget) } : result;
}

export interface StatusResult {
  readonly run_id: string;
  /** 各目标合计。 */
  readonly checked: number;
  readonly total: number;
  readonly remaining: string[];
  readonly finished: boolean;
  /** 各目标分别的进度（好读成体系的单位是树根）。 */
  readonly goals: Array<{ goal: ReviewGoal; checked: number; total: number; remaining: string[] }>;
}

export function status(ctx: OpContext, runId: string): StatusResult {
  const run = ctx.library.ledger.getRun(runId);
  if (run === null) return { run_id: runId, checked: 0, total: 0, remaining: [], finished: false, goals: [] };
  const goals = runProgress(ctx.library.state, run);
  return {
    run_id: runId,
    checked: goals.reduce((sum, item) => sum + item.checked, 0),
    total: goals.reduce((sum, item) => sum + item.total, 0),
    remaining: [...new Set(goals.flatMap((item) => item.remaining))],
    finished: run.finished_seq !== null,
    goals,
  };
}

/** review finish：还有没查过的有效记录就拒绝结束，并列出剩下哪些（F12）。 */
/**
 * F4 暂停/结束本轮：不等查完也能结束这一轮。
 * 进度不丢——每条记录的判断都记在账本里，下次 review_start 开新一轮时会跳过已判过的（F2、F3）。
 */
export function pause(ctx: OpContext, runId: string): { ok: true; run_id: string; remaining: number } | { ok: false; errors: ErrorDetail[] } {
  const run = ctx.library.ledger.getRun(runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const current = status(ctx, runId);
  ctx.library.ledger.finishRun(runId, ctx.library.state.seq);
  return { ok: true, run_id: runId, remaining: current.remaining.length };
}

export function finish(ctx: OpContext, runId: string): { ok: true; run_id: string } | { ok: false; errors: ErrorDetail[] } {
  const run = ctx.library.ledger.getRun(runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const current = status(ctx, runId);
  if (current.remaining.length > 0) return { ok: false, errors: [errorDetail("REVIEW_INCOMPLETE", runId, { remaining: current.remaining })] };
  ctx.library.ledger.finishRun(runId, ctx.library.state.seq);
  return { ok: true, run_id: runId };
}
