/**
 * 复核（操作与接口 2.3；规则总表 F1–F12；待解算法问题 P6）。
 *
 * - 清单（F1）：从根可达的有效记录 + 游离记录，先序（先父后子）。被取代的不查，但要穿过它。
 * - 查过（F2、F3、E4）：当前内容版本已有复核判断，或这一版是评审接受的复核改动（S5）。
 * - 分块（P6）：从先序里第一条未查的开始，按顺序装到再装一条就超预算为止。
 *   代价 = 块内每条的全文（含原文）+ 块外祖先的摘要（每个只算一次）。
 */
import { JudgmentInputSchema, ReviewSubmitSchema, type ErrorDetail, type JudgmentInput } from "../../../shared/schema/requests";
import { findQuote, sentenceSpans, textWidth } from "../../../shared/text";
import { allRoots, childrenOf, isRoot, type KeyPoint, type LibraryState, type RecordState } from "../engine/state";
import type { RunRow } from "../persist/ledger";
import { errorDetail } from "../rules/registry";
import { issueToken, type OpContext } from "./context";
import { submitProposals } from "./propose";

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
  const roots = [...state.records.values()].filter(isRoot).map((record) => record.id).sort();
  for (const root of scope === "全库" ? roots : scope) visit(root);
  if (scope === "全库") {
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
}

export type StartResult = { readonly ok: true; readonly run: RunView; readonly entry?: { roots: string[]; orphans: string[] } } | { readonly ok: false; readonly run?: undefined; readonly errors: ErrorDetail[] };

/** review start：有未结束的就接着它（F4），否则新开一次。 */
export function start(ctx: OpContext, scope: readonly string[] | "全库" = "全库"): StartResult {
  const { library } = ctx;
  const active = library.ledger.activeRun();
  if (active !== null) return { ok: true, run: { run_id: active.run_id, scope: scopeOf(active), base_seq: active.base_seq, finished: false, resumed: true } };
  if (scope !== "全库") {
    const missing = scope.filter((id) => !library.state.records.has(id));
    if (missing.length > 0) return { ok: false, errors: [errorDetail("NOT_FOUND", "scope", { records: missing })] };
  }
  const runId = `run_${library.nextRunSequence()}`;
  const baseSeq = library.state.seq;
  library.write([{ type: "run_started", actor: ctx.actor, at: ctx.at, payload: { run_id: runId, scope: scope === "全库" ? "全库" : [...scope], base_seq: baseSeq } }], {
    extra: (stored) => library.ledger.createRun({ runId, scope: scope === "全库" ? "全库" : JSON.stringify(scope), baseSeq, startedSeq: stored[0]?.seq ?? baseSeq }),
  });
  const list = checklist(library.state, scope);
  const roots = list.filter((id) => {
    const record = library.state.records.get(id);
    return record !== undefined && isRoot(record);
  });
  const rootIds = allRoots(library.state);
  const orphans = list.filter((id) => rootIds.get(id) === null);
  return { ok: true, run: { run_id: runId, scope, base_seq: baseSeq, finished: false, resumed: false }, entry: { roots, orphans } };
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
  readonly remaining: number;
  readonly done: boolean;
}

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

function blockRecord(state: LibraryState, record: RecordState): BlockRecord {
  const sources = [...new Set(record.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))].flatMap((id) => {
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

/** review next：取下一块。 */
export function next(ctx: OpContext, runId: string, budget = 20_000): BlockResult | { ok: false; errors: ErrorDetail[] } {
  const state = ctx.library.state;
  const run = ctx.library.ledger.getRun(runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const order = checklist(state, scopeOf(run)).filter((id) => state.records.get(id)?.checked !== true);
  const records = new Map<string, BlockRecord>();
  const recordOf = (id: string): BlockRecord | null => {
    const record = state.records.get(id);
    if (record === undefined) return null;
    if (!records.has(id)) records.set(id, blockRecord(state, record));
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
  const remaining = order.length - ids.length;
  return {
    run_id: runId,
    block: ids.flatMap((id) => recordOf(id) ?? []),
    ancestor_summaries: ancestors.flatMap((id) => summaryOf(id) ?? []),
    related_summaries: [...related].sort().flatMap((id) => summaryOf(id) ?? []),
    token: issueToken(ctx, [...ids, ...ancestors, ...related]),
    remaining,
    done: remaining === 0,
  };
}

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
  readonly next?: ReturnType<typeof next>;
}

/** review submit：交回这一块的判断和改动；可同时取下一块。 */
export function submit(ctx: OpContext, raw: unknown, budget = 20_000): SubmitResult {
  const { library } = ctx;
  const failure = (errors: readonly ErrorDetail[]): SubmitResult => ({ ok: false, errors, warnings: [], accepted: [], proposals: [] });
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
  const errors = input.judgments.flatMap((judgment, index) => checkJudgment(ctx, JudgmentInputSchema.parse(judgment), reads, index));
  const proposals = submitProposals({ library, runId: input.run_id, tokenReads: reads, actor: ctx.actor, at: ctx.at, proposals: input.proposals });
  errors.push(...proposals.errors);
  if (errors.length > 0) return failure(errors);
  library.write(
    [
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
    ],
    {
      // 判断读的是那条记录的当前版本、改的是它的可信状态：撤回时它要跟着那条记录走（G18）
      extra: (stored) => {
        for (const event of stored) {
          if (event.type !== "judgment_recorded") continue;
          const id = String(event.payload["record_id"] ?? "");
          library.ledger.saveRwset(event.seq, [id], [id]);
        }
      },
    },
  );
  const result: SubmitResult = { ok: true, errors: [], warnings: proposals.warnings, accepted: input.judgments.map((judgment) => judgment.record_id), proposals: proposals.ids };
  return input.next ? { ...result, next: next(ctx, input.run_id, budget) } : result;
}

export interface StatusResult {
  readonly run_id: string;
  readonly checked: number;
  readonly total: number;
  readonly remaining: string[];
  readonly finished: boolean;
}

export function status(ctx: OpContext, runId: string): StatusResult {
  const run = ctx.library.ledger.getRun(runId);
  if (run === null) return { run_id: runId, checked: 0, total: 0, remaining: [], finished: false };
  const list = checklist(ctx.library.state, scopeOf(run));
  const remaining = list.filter((id) => ctx.library.state.records.get(id)?.checked !== true);
  return { run_id: runId, checked: list.length - remaining.length, total: list.length, remaining, finished: run.finished_seq !== null };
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
