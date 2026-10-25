/**
 * 复核流程（操作与接口 2.3；规则总表 F1–F12；待解算法问题 P6）。
 * review start / next / go / submit / status / finish。
 *
 * - 清单（F1）：从根可达的有效记录 + 游离记录，按先序（先父后子）排列。
 * - 查过（F2、F3、E4）：当前内容版本已有复核判断，或这一版是评审接受的复核改动（S5）；
 *   同一记录同一内容版本不重复查，所以复核清单里“已查”的直接跳过。
 * - 分块（P6）：从先序里第一条未查的开始，按顺序往块里装，再装一条就超预算时停。
 *   块的代价 = 块内每条的全文（含原文）+ 块外祖先的摘要（每个只算一次）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { ERRORS } from "../../../shared/schema/errors";
import { JudgmentInputSchema, ReviewSubmitSchema, type ErrorDetail, type JudgmentInput } from "../../../shared/schema/requests";
import { findQuote, sentenceSpans, textWidth } from "../../../shared/text";
import type { Store } from "../store/store";
import { readKeys } from "../write/rwkeys";
import { submitProposals } from "./propose";

export type { JudgmentInput } from "../../../shared/schema/requests";

const AT = (): string => new Date().toISOString();

function err(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  return { code, at, reason: spec?.reason ?? "出错了", next: spec?.next ?? null, ...extras };
}

export interface RunView {
  readonly run_id: string;
  readonly scope: readonly string[] | "全库";
  readonly base_seq: number;
  readonly finished: boolean;
  readonly resumed: boolean;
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

interface RunRow {
  run_id: string;
  scope: string;
  base_seq: number;
  started_seq: number;
  finished_seq: number | null;
}

function getRun(store: Store, runId: string): RunRow | null {
  return store.db.query("SELECT run_id, scope, base_seq, started_seq, finished_seq FROM review_runs WHERE run_id = ?").get(runId) as RunRow | null;
}

function activeRun(store: Store): RunRow | null {
  return store.db
    .query("SELECT run_id, scope, base_seq, started_seq, finished_seq FROM review_runs WHERE finished_seq IS NULL ORDER BY started_seq DESC LIMIT 1")
    .get() as RunRow | null;
}

function scopeOf(run: RunRow): readonly string[] | "全库" {
  return run.scope === "全库" ? "全库" : (JSON.parse(run.scope) as string[]);
}

function parentOf(store: Store, recordId: string): string | null {
  const parent = store.getRow("d_p1_records", "record_id = ?", [recordId])?.["parent_id"];
  return typeof parent === "string" ? parent : null;
}

function isValid(store: Store, recordId: string): boolean {
  return Number(store.getRow("d_p6_valid", "record_id = ?", [recordId])?.["valid"] ?? 1) === 1;
}

function childrenOf(store: Store, recordId: string): string[] {
  return (store.db.query("SELECT child_id FROM d_p4_children WHERE parent_id = ? ORDER BY added_seq, child_id").all(recordId) as Array<{ child_id: string }>).map((row) => row.child_id);
}

function orphanIds(store: Store): string[] {
  return (
    store.db
      .query(
        "SELECT p.record_id FROM d_p5_roots p LEFT JOIN d_p1_records r ON r.record_id = p.root_id AND r.is_root = 1 " +
          "WHERE p.root_id IS NULL OR r.record_id IS NULL ORDER BY p.record_id",
      )
      .all() as Array<{ record_id: string }>
  ).map((row) => row.record_id);
}

/**
 * 要查的清单（F1）：从根可达的有效记录 + 游离记录，先序排列。
 * 被取代的记录不查，但要穿过它：它下面可能还挂着留在原处的有效记录。
 * 一次读出父子关系和有效性，在内存里展开（一万条记录不逐条查库）。
 */
export function checklist(store: Store, scope: readonly string[] | "全库" = "全库"): string[] {
  const records = store.db.query("SELECT r.record_id AS id, r.parent_id AS parent, r.is_root AS root, COALESCE(v.valid, 1) AS valid FROM d_p1_records r LEFT JOIN d_p6_valid v ON v.record_id = r.record_id").all() as Array<{ id: string; parent: string | null; root: number; valid: number }>;
  const children = new Map<string, string[]>();
  for (const row of store.db.query("SELECT child_id, parent_id FROM d_p4_children ORDER BY parent_id, added_seq, child_id").all() as Array<{ child_id: string; parent_id: string }>) {
    children.set(row.parent_id, [...(children.get(row.parent_id) ?? []), row.child_id]);
  }
  const byId = new Map(records.map((row) => [row.id, row]));
  const roots = records.filter((row) => row.root === 1 && row.parent === null).map((row) => row.id).sort();
  const rootIds = scope === "全库" ? roots : [...scope];
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (start: string): void => {
    const stack = [start];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      if ((byId.get(id)?.valid ?? 1) === 1) ordered.push(id);
      const kids = children.get(id) ?? [];
      for (let index = kids.length - 1; index >= 0; index -= 1) stack.push(kids[index] ?? "");
    }
  };
  for (const rootId of rootIds) visit(rootId);
  if (scope === "全库") {
    for (const orphan of orphanIds(store)) {
      if (seen.has(orphan)) continue;
      // 游离记录从它所在的最高一级开始先序展开
      let top = orphan;
      for (let parent = byId.get(top)?.parent ?? null; parent !== null && !seen.has(parent); parent = byId.get(top)?.parent ?? null) top = parent;
      visit(top);
    }
  }
  return ordered;
}

/** 当前内容版本已经查过的记录（S5），一次读出。 */
function checkedRecords(store: Store): Set<string> {
  return new Set((store.db.query("SELECT record_id FROM d_s5_checked WHERE checked = 1").all() as Array<{ record_id: string }>).map((row) => row.record_id));
}


/** R12：本次复核清单里已查过的记录。 */
export function checkedSet(store: Store, runId: string): Set<string> {
  const run = getRun(store, runId);
  if (run === null) return new Set();
  const checked = checkedRecords(store);
  return new Set(checklist(store, scopeOf(run)).filter((recordId) => checked.has(recordId)));
}

export interface StartResult {
  readonly ok: boolean;
  readonly run?: RunView;
  readonly entry?: { roots: string[]; orphans: string[] };
  readonly errors?: readonly ErrorDetail[];
}

/** review start：有未结束的就接着它（F4），否则新开一次。 */
export function start(store: Store, scope: readonly string[] | "全库" = "全库", actor = "agent:unknown"): StartResult {
  const existing = activeRun(store);
  if (existing !== null) {
    return { ok: true, run: { run_id: existing.run_id, scope: scopeOf(existing), base_seq: existing.base_seq, finished: false, resumed: true } };
  }
  if (scope !== "全库") {
    const missing = scope.filter((rootId) => store.getRow("d_p1_records", "record_id = ?", [rootId]) === null);
    if (missing.length > 0) return { ok: false, errors: [err("NOT_FOUND", "scope", { records: missing })] };
  }
  const runId = `run_${store.nextRunSequence()}`;
  const baseSeq = store.eventCount();
  const event: NewEvent = {
    type: "run_started",
    actor,
    at: AT(),
    payload: { run_id: runId, scope: scope === "全库" ? "全库" : [...scope], base_seq: baseSeq },
  };
  store.appendEvents([event], {
    extraWrites: () => {
      store.db
        .query("INSERT INTO review_runs (run_id, scope, base_seq, started_seq, finished_seq) VALUES (?, ?, ?, ?, NULL)")
        .run(runId, scope === "全库" ? "全库" : JSON.stringify(scope), baseSeq, store.eventCount());
    },
  });
  const list = checklist(store, scope);
  return {
    ok: true,
    run: { run_id: runId, scope, base_seq: baseSeq, finished: false, resumed: false },
    entry: { roots: list.filter((recordId) => store.getRow("d_p1_records", "record_id = ?", [recordId])?.["is_root"] === 1), orphans: orphanIds(store) },
  };
}

interface RecordRow {
  record_id: string;
  title: string;
  purpose: string;
  detail: string;
  goal: string | null;
  progress: string | null;
  key_points: string;
}

function recordRow(store: Store, recordId: string): RecordRow | null {
  const row = store.getRow("d_p1_records", "record_id = ?", [recordId]);
  if (row === null) return null;
  return {
    record_id: recordId,
    title: String(row["title"] ?? ""),
    purpose: String(row["purpose"] ?? ""),
    detail: String(row["detail"] ?? ""),
    goal: typeof row["goal"] === "string" ? row["goal"] : null,
    progress: typeof row["progress"] === "string" ? row["progress"] : null,
    key_points: String(row["key_points"] ?? "[]"),
  };
}

export function parseKeyPoints(json: string): Array<{ kp_id: string; text: string; cite: { source_id: string; quote: string } | null }> {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (typeof item !== "object" || item === null) return [];
      const keyPoint = item as { kp_id?: unknown; text?: unknown; cite?: { source_id?: unknown; quote?: unknown } };
      if (typeof keyPoint.kp_id !== "string" || typeof keyPoint.text !== "string") return [];
      const cite =
        keyPoint.cite !== undefined && typeof keyPoint.cite.source_id === "string" && typeof keyPoint.cite.quote === "string"
          ? { source_id: keyPoint.cite.source_id, quote: keyPoint.cite.quote }
          : null;
      return [{ kp_id: keyPoint.kp_id, text: keyPoint.text, cite }];
    });
  } catch {
    return [];
  }
}

/**
 * 原文里没被这条记录的任何关键结论引用的句子（R7，F5 的“原文 → 记录”方向）。
 * 句子与引文在原文里的位置有重叠就算引用了。句号从 1 起，与 judgment 的 sentence_no 对应。
 */
export function uncitedSentences(
  keyPoints: ReadonlyArray<{ cite: { source_id: string; quote: string } | null }>,
  sources: ReadonlyArray<{ source_id: string; text: string }>,
): Array<{ source_id: string; sentence_no: number; text: string }> {
  const result: Array<{ source_id: string; sentence_no: number; text: string }> = [];
  for (const source of sources) {
    const ranges: Array<{ start: number; end: number }> = [];
    for (const keyPoint of keyPoints) {
      if (keyPoint.cite === null || keyPoint.cite.source_id !== source.source_id) continue;
      const found = findQuote(source.text, keyPoint.cite.quote);
      if (found.kind === "found") ranges.push({ start: found.originalStart, end: found.originalEnd });
    }
    sentenceSpans(source.text).forEach((sentence, index) => {
      const cited = ranges.some((range) => range.start < sentence.end && sentence.start < range.end);
      if (!cited) result.push({ source_id: source.source_id, sentence_no: index + 1, text: sentence.text });
    });
  }
  return result;
}

function blockRecord(store: Store, recordId: string): BlockRecord | null {
  const row = recordRow(store, recordId);
  if (row === null) return null;
  const keyPoints = parseKeyPoints(row.key_points);
  const sourceIds = [...new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === null ? [] : [keyPoint.cite.source_id])))];
  const sources = sourceIds.flatMap((sourceId) => {
    const source = store.db.query("SELECT source_id, locator, text FROM sources WHERE source_id = ?").get(sourceId) as { source_id: string; locator: string; text: string } | null;
    return source === null ? [] : [source];
  });
  return {
    record_id: recordId,
    title: row.title,
    purpose: row.purpose,
    key_points: keyPoints,
    detail: row.detail,
    goal: row.goal,
    progress: row.progress,
    content_version: Number(store.getRow("d_p2_versions", "record_id = ?", [recordId])?.["content_version"] ?? 0),
    sources,
    uncited_sentences: uncitedSentences(keyPoints, sources),
  };
}

/** 全文代价 w(v)：记录本身的文字 + 它引的原文（P6）。 */
function fullCost(record: BlockRecord): number {
  const own = [record.title, record.purpose, record.detail, record.goal ?? "", record.progress ?? "", ...record.key_points.map((keyPoint) => keyPoint.text)].join("");
  return textWidth(own) + record.sources.reduce((sum, source) => sum + textWidth(source.text), 0);
}

/** 本轮对这条记录已交的判断（给远处上文的摘要附上）。 */
function judgedThisRun(store: Store, runId: string, recordId: string): string | null {
  const events = store.readEventsOfType("judgment_recorded", { includeVoided: false }).filter((event) => event.payload["run_id"] === runId && event.payload["record_id"] === recordId);
  const last = events.at(-1);
  return last === undefined ? null : String(last.payload["verdict"] ?? "");
}

function summarise(store: Store, runId: string, recordId: string): Summary | null {
  const row = recordRow(store, recordId);
  if (row === null) return null;
  return { record_id: recordId, title: row.title, key_points: parseKeyPoints(row.key_points).map((keyPoint) => keyPoint.text), judged_this_run: judgedThisRun(store, runId, recordId) };
}

/** 摘要代价 s(u)：标题 + 关键结论（P6）。 */
function summaryCost(summary: Summary): number {
  return textWidth(summary.title + summary.key_points.join(""));
}

function ancestorsOf(store: Store, recordId: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>([recordId]);
  for (let cursor = parentOf(store, recordId); cursor !== null && !seen.has(cursor); cursor = parentOf(store, cursor)) {
    seen.add(cursor);
    result.push(cursor);
  }
  return result;
}

/**
 * P6 分块：在“块是先序里连续一段未查记录”的前提下，从第一条开始装到再装一条就超预算为止，块数最少。
 * 单独一条就超预算时，这一块只放它（超长记录另行分页，不在 P6 内）。
 */
export function planBlock(
  order: readonly string[],
  full: (recordId: string) => number,
  ancestors: (recordId: string) => readonly string[],
  summary: (recordId: string) => number,
  budget: number,
): string[] {
  const block: string[] = [];
  const inBlock = new Set<string>();
  let cost = 0;
  const summarised = new Set<string>();
  for (const recordId of order) {
    // 加入 v：加 w(v)；v 若原本是块外祖先，去掉它的摘要；再加上 v 的祖先里还不在块内、也还没算过的摘要
    let delta = full(recordId);
    if (summarised.has(recordId)) delta -= summary(recordId);
    const newAncestors = ancestors(recordId).filter((ancestor) => !inBlock.has(ancestor) && !summarised.has(ancestor));
    delta += newAncestors.reduce((sum, ancestor) => sum + summary(ancestor), 0);
    if (block.length > 0 && cost + delta > budget) break;
    block.push(recordId);
    inBlock.add(recordId);
    summarised.delete(recordId);
    for (const ancestor of newAncestors) summarised.add(ancestor);
    cost += delta;
  }
  return block;
}

/** review next：取下一块。 */
export function next(store: Store, runId: string, budgetChars = 20_000): BlockResult | { ok: false; errors: ErrorDetail[] } {
  const run = getRun(store, runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [err("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const checked = checkedRecords(store);
  const order = checklist(store, scopeOf(run)).filter((recordId) => !checked.has(recordId));
  const records = new Map<string, BlockRecord>();
  const recordOf = (recordId: string): BlockRecord | null => {
    if (!records.has(recordId)) {
      const record = blockRecord(store, recordId);
      if (record !== null) records.set(recordId, record);
    }
    return records.get(recordId) ?? null;
  };
  const summaries = new Map<string, Summary>();
  const summaryOf = (recordId: string): Summary | null => {
    if (!summaries.has(recordId)) {
      const value = summarise(store, runId, recordId);
      if (value !== null) summaries.set(recordId, value);
    }
    return summaries.get(recordId) ?? null;
  };
  const blockIds = planBlock(
    order,
    (recordId) => {
      const record = recordOf(recordId);
      return record === null ? 0 : fullCost(record);
    },
    (recordId) => ancestorsOf(store, recordId),
    (recordId) => {
      const value = summaryOf(recordId);
      return value === null ? 0 : summaryCost(value);
    },
    budgetChars,
  );
  const inBlock = new Set(blockIds);
  const ancestorIds: string[] = [];
  for (const recordId of blockIds) for (const ancestor of ancestorsOf(store, recordId)) if (!inBlock.has(ancestor) && !ancestorIds.includes(ancestor)) ancestorIds.push(ancestor);
  const related = new Set<string>();
  for (const recordId of blockIds) {
    const rows = store.db.query("SELECT from_id, to_id FROM d_p7_relations WHERE from_id = ? OR to_id = ?").all(recordId, recordId) as Array<{ from_id: string; to_id: string }>;
    for (const row of rows) related.add(row.from_id === recordId ? row.to_id : row.from_id);
  }
  for (const id of [...inBlock, ...ancestorIds]) related.delete(id);
  const reads = [...blockIds, ...ancestorIds, ...related].flatMap((recordId) => {
    const version = store.semanticVersion(recordId);
    return version === null ? [] : [{ record_id: recordId, semantic_version: version }];
  });
  const remaining = order.length - blockIds.length;
  return {
    run_id: runId,
    block: blockIds.flatMap((recordId) => {
      const record = recordOf(recordId);
      return record === null ? [] : [record];
    }),
    ancestor_summaries: ancestorIds.flatMap((recordId) => {
      const value = summaryOf(recordId);
      return value === null ? [] : [value];
    }),
    related_summaries: [...related].sort().flatMap((recordId) => {
      const value = summaryOf(recordId);
      return value === null ? [] : [value];
    }),
    token: store.issueToken(reads, AT()),
    remaining,
    done: remaining === 0,
  };
}

/** review go：单独看一条记录（它的全文 + 父和子的全文 + 更远祖先的摘要）。 */
export function go(store: Store, recordId: string, runId = ""): {
  record: BlockRecord | null;
  nearby: BlockRecord[];
  distant: Summary[];
  token: string;
} {
  const record = blockRecord(store, recordId);
  const nearby: BlockRecord[] = [];
  const parent = parentOf(store, recordId);
  if (parent !== null) {
    const view = blockRecord(store, parent);
    if (view !== null) nearby.push(view);
  }
  for (const child of childrenOf(store, recordId)) {
    const view = blockRecord(store, child);
    if (view !== null) nearby.push(view);
  }
  const distant = (parent === null ? [] : ancestorsOf(store, parent)).flatMap((ancestor) => {
    const value = summarise(store, runId, ancestor);
    return value === null ? [] : [value];
  });
  const reads = [recordId, ...nearby.map((entry) => entry.record_id), ...distant.map((entry) => entry.record_id)].flatMap((id) => {
    const version = store.semanticVersion(id);
    return version === null ? [] : [{ record_id: id, semantic_version: version }];
  });
  return { record, nearby, distant, token: store.issueToken(reads, AT()) };
}

export interface SubmitResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly warnings: readonly ErrorDetail[];
  readonly accepted: string[];
  readonly proposals: string[];
  readonly next?: BlockResult | { ok: false; errors: ErrorDetail[] };
}

function failure(errors: readonly ErrorDetail[]): SubmitResult {
  return { ok: false, errors, warnings: [], accepted: [], proposals: [] };
}

/** F5–F7、F12：一条复核判断的验收。 */
function checkJudgment(store: Store, judgment: JudgmentInput, readVersions: ReadonlyMap<string, number>, actor: string, index: number): ErrorDetail[] {
  const at = `judgments[${index}]`;
  const row = recordRow(store, judgment.record_id);
  if (row === null) return [err("NOT_FOUND", at, { record: judgment.record_id })];
  if (!isValid(store, judgment.record_id)) return [err("TARGET_SUPERSEDED", at, { record: judgment.record_id })];
  // F12：判断的那条记录必须带当前语义版本的读取令牌；判断针对的是当前内容版本
  const currentSemantic = store.semanticVersion(judgment.record_id);
  if (!readVersions.has(judgment.record_id)) return [err("NOT_READ", at, { record: judgment.record_id })];
  const currentContent = Number(store.getRow("d_p2_versions", "record_id = ?", [judgment.record_id])?.["content_version"] ?? -1);
  if (readVersions.get(judgment.record_id) !== currentSemantic || judgment.content_version !== currentContent) {
    return [err("STALE_READ", at, { record: judgment.record_id })];
  }
  // F6：写这一版的模型，不能给这一版做复核判断
  const contentAuthor = String(store.getRow("d_s2_startpoints", "record_id = ?", [judgment.record_id])?.["content_author"] ?? "");
  if (contentAuthor !== "" && contentAuthor === actor) return [err("SAME_MODEL", at, { record: judgment.record_id })];
  const errors: ErrorDetail[] = [];
  const keyPoints = parseKeyPoints(row.key_points);
  // F5：记录 → 原文：每条关键结论都要有对照
  const missingKeyPoints = keyPoints.filter((keyPoint) => !judgment.key_points.some((entry) => entry.kp_id === keyPoint.kp_id));
  if (missingKeyPoints.length > 0) errors.push(err("AUDIT_INCOMPLETE", `${at}.key_points`, { missing: missingKeyPoints.map((keyPoint) => keyPoint.kp_id) }));
  // F7：判断里的引文要能核验
  judgment.key_points.forEach((entry, entryIndex) => {
    if (entry.cite === null) return;
    const text = store.sourceText(entry.cite.source_id);
    if (text === null) {
      errors.push(err("NOT_FOUND", `${at}.key_points[${entryIndex}].cite`, { source: entry.cite.source_id }));
      return;
    }
    const found = findQuote(text, entry.cite.quote);
    if (found.kind === "not_found") errors.push(err("QUOTE_NOT_FOUND", `${at}.key_points[${entryIndex}].cite`, { nearest: found.nearestSentence }));
    if (found.kind === "ambiguous") errors.push(err("QUOTE_AMBIGUOUS", `${at}.key_points[${entryIndex}].cite`, { occurrences: found.count }));
  });
  // F5：原文 → 记录：每句没被引用的原文都要给结论
  const record = blockRecord(store, judgment.record_id);
  const expected = record?.uncited_sentences ?? [];
  const provided = new Set(judgment.uncited.map((entry) => entry.sentence_no));
  const missingSentences = expected.filter((sentence) => !provided.has(sentence.sentence_no));
  if (missingSentences.length > 0) errors.push(err("AUDIT_INCOMPLETE", `${at}.uncited`, { missing_sentences: missingSentences.map((sentence) => ({ source_id: sentence.source_id, sentence_no: sentence.sentence_no })) }));
  return errors;
}

/** review submit：交回这一块的判断和改动；可同时取下一块。 */
export function submit(store: Store, raw: unknown, actor: string, budgetChars = 20_000): SubmitResult {
  const parsed = ReviewSubmitSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return failure([err("FORMAT_INVALID", issue?.path.join(".") ?? "request", { detail: issue?.message ?? "结构不对" })]);
  }
  const input = parsed.data;
  const run = getRun(store, input.run_id);
  if (run === null || run.finished_seq !== null) return failure([err("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })]);
  const readVersions = new Map<string, number>();
  for (const token of input.tokens) {
    const reads = store.tokenReads(token);
    if (reads === null) return failure([err("NOT_READ", "tokens", { token })]);
    for (const read of reads) readVersions.set(read.record_id, read.semantic_version);
  }
  const errors: ErrorDetail[] = [];
  input.judgments.forEach((judgment, index) => errors.push(...checkJudgment(store, JudgmentInputSchema.parse(judgment), readVersions, actor, index)));
  const at = AT();
  const proposals = submitProposals({ store, runId: input.run_id, tokenReads: readVersions, actor, proposals: input.proposals, at });
  errors.push(...proposals.errors);
  if (errors.length > 0) return failure(errors);

  const judgmentEvents: NewEvent[] = input.judgments.map((judgment) => ({
    type: "judgment_recorded",
    actor,
    at,
    payload: {
      record_id: judgment.record_id,
      content_version: judgment.content_version,
      run_id: input.run_id,
      verdict: judgment.verdict,
      key_points: judgment.key_points.map((entry) => ({ kp_id: entry.kp_id, cite: entry.cite, verdict: entry.verdict })),
      uncited: judgment.uncited,
      note: judgment.note ?? "",
    },
  }));
  store.appendEvents([...judgmentEvents, ...proposals.events], {
    extraWrites: () => {
      // 判断读的是那条记录的当前版本，改的是它的可信状态：撤回时它要跟着那条记录走（G18）
      const last = store.eventCount();
      const first = last - judgmentEvents.length - proposals.events.length + 1;
      judgmentEvents.forEach((event, index) => {
        const recordId = String((event.payload as unknown as Record<string, unknown>)["record_id"] ?? "");
        store.saveRwset(first + index, readKeys([recordId], []), [recordId]);
      });
    },
  });
  const result: SubmitResult = {
    ok: true,
    errors: [],
    warnings: proposals.warnings,
    accepted: input.judgments.map((judgment) => judgment.record_id),
    proposals: proposals.proposalIds,
  };
  return input.next ? { ...result, next: next(store, input.run_id, budgetChars) } : result;
}

export interface StatusResult {
  readonly run_id: string;
  readonly checked: number;
  readonly total: number;
  readonly remaining: string[];
  readonly finished: boolean;
}

export function status(store: Store, runId: string): StatusResult {
  const run = getRun(store, runId);
  if (run === null) return { run_id: runId, checked: 0, total: 0, remaining: [], finished: false };
  const list = checklist(store, scopeOf(run));
  const checked = checkedRecords(store);
  const remaining = list.filter((recordId) => !checked.has(recordId));
  return { run_id: runId, checked: list.length - remaining.length, total: list.length, remaining, finished: run.finished_seq !== null };
}

export type FinishResult = { readonly ok: true; readonly run_id: string } | { readonly ok: false; readonly errors: readonly ErrorDetail[] };

/** review finish：还有没查过的有效记录就拒绝结束，并列出剩下哪些（F12）。 */
export function finish(store: Store, runId: string): FinishResult {
  const run = getRun(store, runId);
  if (run === null || run.finished_seq !== null) return { ok: false, errors: [err("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })] };
  const current = status(store, runId);
  if (current.remaining.length > 0) return { ok: false, errors: [err("REVIEW_INCOMPLETE", runId, { remaining: current.remaining })] };
  store.db.query("UPDATE review_runs SET finished_seq = ? WHERE run_id = ?").run(store.eventCount(), runId);
  return { ok: true, run_id: runId };
}
