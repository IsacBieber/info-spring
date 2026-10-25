/**
 * 复核流程（M6；操作与接口 2.3、规则总表 F1–F12）。
 * review start / next / go / submit / status / finish；块按先序连续装满预算（P6 的简化版）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import type { ErrorDetail } from "../../../shared/schema/requests";
import { ERRORS } from "../../../shared/schema/errors";
import { findQuote, splitSentences, textWidth } from "../../../shared/text";
import type { Store } from "../store/store";

const AT = () => new Date().toISOString();

function err(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  return {
    code,
    at,
    reason: spec?.reason ?? "出错了",
    next: spec?.next ?? null,
    ...extras,
  };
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
  readonly sources: Array<{ source_id: string; locator: string; text: string }>;
  readonly uncited_sentences: Array<{ source_id: string; sentence_no: number; text: string }>;
}

export interface BlockResult {
  readonly run_id: string;
  readonly block: BlockRecord[];
  readonly ancestor_summaries: Array<{ record_id: string; title: string; key_points: string[] }>;
  readonly related_summaries: Array<{ record_id: string; title: string }>;
  readonly token: string;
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
  return store.db
    .query("SELECT run_id, scope, base_seq, started_seq, finished_seq FROM review_runs WHERE run_id = ?")
    .get(runId) as RunRow | null;
}

function activeRun(store: Store): RunRow | null {
  return store.db
    .query("SELECT run_id, scope, base_seq, started_seq, finished_seq FROM review_runs WHERE finished_seq IS NULL ORDER BY started_seq DESC LIMIT 1")
    .get() as RunRow | null;
}

/** 要查的清单：从根可达的有效记录 + 游离记录（F1）。 */
export function checklist(store: Store, scope: readonly string[] | "全库" = "全库"): string[] {
  const roots = store.db
    .query("SELECT record_id FROM d_p1_records WHERE is_root = 1 ORDER BY record_id")
    .all() as Array<{ record_id: string }>;
  const rootIds = scope === "全库" ? roots.map((row) => row.record_id) : scope;
  const ordered: string[] = [];
  const seen = new Set<string>();
  const visit = (recordId: string): void => {
    if (seen.has(recordId)) return;
    seen.add(recordId);
    const valid = store.getRow("d_p6_valid", "record_id = ?", [recordId]);
    if (Number(valid?.["valid"] ?? 1) === 0) return;
    ordered.push(recordId);
    const children = store.db
      .query("SELECT child_id FROM d_p4_children WHERE parent_id = ? ORDER BY added_seq")
      .all(recordId) as Array<{ child_id: string }>;
    for (const child of children) visit(child.child_id);
  };
  for (const rootId of rootIds) visit(rootId);
  const orphans = store.db
    .query(
      "SELECT p.record_id FROM d_p5_roots p LEFT JOIN d_p1_records r ON r.record_id = p.root_id AND r.is_root = 1 " +
        "WHERE p.root_id IS NULL OR r.record_id IS NULL ORDER BY p.record_id",
    )
    .all() as Array<{ record_id: string }>;
  for (const orphan of orphans) {
    if (!seen.has(orphan.record_id)) {
      seen.add(orphan.record_id);
      ordered.push(orphan.record_id);
    }
  }
  return ordered;
}

/** 本次复核里“当前内容版本已被判断”的记录（R12）。 */
export function checkedSet(store: Store, runId: string): Set<string> {
  const checked = new Set<string>();
  for (const event of store.readEvents()) {
    if (event.type !== "judgment_recorded") continue;
    if (event.payload["run_id"] !== runId) continue;
    const recordId = event.payload["record_id"];
    if (typeof recordId !== "string") continue;
    const versions = store.getRow("d_p2_versions", "record_id = ?", [recordId]);
    if (Number(versions?.["content_version"] ?? -1) === Number(event.payload["content_version"] ?? -2)) {
      checked.add(recordId);
    }
  }
  return checked;
}

export interface StartResult {
  readonly ok: boolean;
  readonly run?: RunView;
  readonly entry?: { roots: string[]; orphans: string[] };
}

/** review start：有未结束的就接着它（F4），否则新开一次。 */
export function start(store: Store, scope: readonly string[] | "全库" = "全库"): StartResult {
  const existing = activeRun(store);
  if (existing !== null) {
    return {
      ok: true,
      run: {
        run_id: existing.run_id,
        scope: existing.scope === "全库" ? "全库" : (JSON.parse(existing.scope) as string[]),
        base_seq: existing.base_seq,
        finished: false,
        resumed: true,
      },
    };
  }
  const runId = `run_${store.nextRunSequence()}`;
  const list = checklist(store, scope);
  const roots = list.filter((recordId) => store.getRow("d_p1_records", "record_id = ?", [recordId])?.["is_root"] === 1);
  const orphans = (
    store.db
      .query(
        "SELECT p.record_id FROM d_p5_roots p LEFT JOIN d_p1_records r ON r.record_id = p.root_id AND r.is_root = 1 " +
          "WHERE p.root_id IS NULL OR r.record_id IS NULL ORDER BY p.record_id",
      )
      .all() as Array<{ record_id: string }>
  ).map((row) => row.record_id);
  const baseSeq = store.eventCount();
  const event: NewEvent = {
    type: "run_started",
    actor: "agent:reviewer",
    at: AT(),
    payload: { run_id: runId, scope: scope === "全库" ? "全库" : [...scope], base_seq: baseSeq },
  };
  store.appendEvents([event]);
  store.db
    .query("INSERT INTO review_runs (run_id, scope, base_seq, started_seq, finished_seq) VALUES (?, ?, ?, ?, NULL)")
    .run(runId, scope === "全库" ? "全库" : JSON.stringify(scope), baseSeq, store.eventCount());
  return {
    ok: true,
    run: { run_id: runId, scope, base_seq: baseSeq, finished: false, resumed: false },
    entry: { roots, orphans },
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

function parseKeyPoints(json: string): Array<{ kp_id: string; text: string; cite: { source_id: string; quote: string } | null }> {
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

function blockRecord(store: Store, recordId: string): BlockRecord | null {
  const row = recordRow(store, recordId);
  if (row === null) return null;
  const keyPoints = parseKeyPoints(row.key_points);
  const sourceIds = new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === null ? [] : [keyPoint.cite.source_id])));
  const sources = store
    .readSources()
    .filter((source) => sourceIds.has(source.source_id))
    .map((source) => ({ source_id: source.source_id, locator: source.locator, text: source.text }));
  const uncited: Array<{ source_id: string; sentence_no: number; text: string }> = [];
  for (const source of sources) {
    const sentences = splitSentences(source.text);
    const cited = new Set<number>();
    for (const keyPoint of keyPoints) {
      if (keyPoint.cite === null || keyPoint.cite.source_id !== source.source_id) continue;
      const normalizedQuote = keyPoint.cite.quote.replace(/\s+/gu, " ").trim();
      sentences.forEach((sentence, index) => {
        if (sentence.replace(/\s+/gu, " ").trim().includes(normalizedQuote)) cited.add(index);
      });
    }
    sentences.forEach((sentence, index) => {
      if (!cited.has(index)) uncited.push({ source_id: source.source_id, sentence_no: index + 1, text: sentence });
    });
  }
  return {
    record_id: recordId,
    title: row.title,
    purpose: row.purpose,
    key_points: keyPoints,
    detail: row.detail,
    goal: row.goal,
    progress: row.progress,
    sources,
    uncited_sentences: uncited,
  };
}

function summarise(store: Store, recordId: string): { record_id: string; title: string; key_points: string[] } | null {
  const row = recordRow(store, recordId);
  if (row === null) return null;
  return { record_id: recordId, title: row.title, key_points: parseKeyPoints(row.key_points).map((keyPoint) => keyPoint.text) };
}

/** review next：从先序第一条未查的开始，连续装满预算（P6 简化：只按字数）。 */
export function next(store: Store, runId: string, budgetChars = 20_000): BlockResult {
  const run = getRun(store, runId);
  if (run === null) throw new Error("复核不存在");
  const scope = run.scope === "全库" ? "全库" : (JSON.parse(run.scope) as string[]);
  const list = checklist(store, scope);
  const checked = checkedSet(store, runId);
  const blockIds: string[] = [];
  let used = 0;
  let started = false;
  for (const recordId of list) {
    if (checked.has(recordId) && !started) continue;
    const row = recordRow(store, recordId);
    if (row === null) continue;
    const cost = textWidth(`${row.title}${row.purpose}${row.detail}`);
    if (started && used + cost > budgetChars) break;
    started = true;
    blockIds.push(recordId);
    used += cost;
  }
  const block = blockIds.flatMap((recordId) => {
    const record = blockRecord(store, recordId);
    return record === null ? [] : [record];
  });
  const ancestorSet = new Set<string>();
  for (const recordId of blockIds) {
    let cursor = store.getRow("d_p1_records", "record_id = ?", [recordId])?.["parent_id"];
    while (typeof cursor === "string") {
      if (!blockIds.includes(cursor)) ancestorSet.add(cursor);
      cursor = store.getRow("d_p1_records", "record_id = ?", [cursor])?.["parent_id"];
    }
  }
  const related = new Set<string>();
  for (const recordId of blockIds) {
    const rows = store.db
      .query("SELECT from_id, to_id FROM d_p7_relations WHERE from_id = ? OR to_id = ?")
      .all(recordId, recordId) as Array<{ from_id: string; to_id: string }>;
    for (const row of rows) related.add(row.from_id === recordId ? row.to_id : row.from_id);
  }
  for (const id of blockIds) related.delete(id);
  const reads = blockIds.flatMap((recordId) => {
    const version = store.semanticVersion(recordId);
    return version === null ? [] : [{ record_id: recordId, semantic_version: version }];
  });
  const token = store.issueToken(reads, AT());
  return {
    run_id: runId,
    block,
    ancestor_summaries: [...ancestorSet].flatMap((id) => {
      const summary = summarise(store, id);
      return summary === null ? [] : [summary];
    }),
    related_summaries: [...related].flatMap((id) => {
      const summary = summarise(store, id);
      return summary === null ? [] : [{ record_id: id, title: summary.title }];
    }),
    token,
    done: checked.size + blockIds.filter((id) => !checked.has(id)).length >= list.length,
  };
}

/** review go：单独看一条记录（细节 + 附近全文 + 远处摘要）。 */
export function go(store: Store, recordId: string): {
  record: BlockRecord | null;
  nearby: BlockRecord[];
  distant: Array<{ record_id: string; title: string }>;
  token: string;
} {
  const record = blockRecord(store, recordId);
  const nearby: BlockRecord[] = [];
  const parent = store.getRow("d_p1_records", "record_id = ?", [recordId])?.["parent_id"];
  if (typeof parent === "string") {
    const view = blockRecord(store, parent);
    if (view !== null) nearby.push(view);
  }
  const children = store.db.query("SELECT child_id FROM d_p4_children WHERE parent_id = ? ORDER BY added_seq").all(recordId) as Array<{ child_id: string }>;
  for (const child of children) {
    const view = blockRecord(store, child.child_id);
    if (view !== null) nearby.push(view);
  }
  const distant: Array<{ record_id: string; title: string }> = [];
  let cursor = typeof parent === "string" ? store.getRow("d_p1_records", "record_id = ?", [parent])?.["parent_id"] : null;
  while (typeof cursor === "string") {
    const row = recordRow(store, cursor);
    if (row !== null) distant.push({ record_id: cursor, title: row.title });
    cursor = store.getRow("d_p1_records", "record_id = ?", [cursor])?.["parent_id"];
  }
  const reads = [recordId, ...nearby.map((entry) => entry.record_id)].flatMap((id) => {
    const version = store.semanticVersion(id);
    return version === null ? [] : [{ record_id: id, semantic_version: version }];
  });
  return { record, nearby, distant, token: store.issueToken(reads, AT()) };
}

// ---------------------------------------------------------------------------
// review submit
// ---------------------------------------------------------------------------

export interface JudgmentInput {
  readonly record_id: string;
  readonly content_version: number;
  readonly verdict: "一致" | "有误" | "不确定";
  readonly key_points: ReadonlyArray<{
    kp_id: string;
    cite: { source_id: string; quote: string } | null;
    verdict: "一致" | "有误" | "不确定";
  }>;
  readonly uncited: ReadonlyArray<{ sentence_no: number; verdict: "已覆盖" | "不重要" | "遗漏" }>;
  readonly note?: string;
}

export interface ProposalInput {
  readonly proposal_id: string;
  readonly target: string;
  readonly event: Record<string, unknown>;
  readonly base_versions: Record<string, number>;
  readonly summary: string;
  readonly reason: string;
  readonly cites: ReadonlyArray<{ source_id: string; quote: string }>;
}

export interface SubmitResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly accepted: string[];
  readonly proposals: string[];
}

export function submit(input: {
  store: Store;
  runId: string;
  token: string;
  judgments: readonly JudgmentInput[];
  proposals?: readonly ProposalInput[];
  model: string;
}): SubmitResult {
  const { store, runId, token } = input;
  const errors: ErrorDetail[] = [];
  const run = getRun(store, runId);
  if (run === null || run.finished_seq !== null) {
    return { ok: false, errors: [err("FORMAT_INVALID", "run_id", { detail: "复核不存在或已结束" })], accepted: [], proposals: [] };
  }
  const tokenReads = store.tokenReads(token) ?? [];
  const readVersions = new Map(tokenReads.map((read) => [read.record_id, read.semantic_version]));

  for (const judgment of input.judgments) {
    const row = recordRow(store, judgment.record_id);
    if (row === null) {
      errors.push(err("NOT_FOUND", judgment.record_id));
      continue;
    }
    const versions = store.getRow("d_p2_versions", "record_id = ?", [judgment.record_id]);
    const currentContentVersion = Number(versions?.["content_version"] ?? -1);
    if (judgment.content_version !== currentContentVersion || readVersions.get(judgment.record_id) !== currentContentVersion) {
      errors.push(err("STALE_READ", judgment.record_id));
      continue;
    }
    const contentAuthor = String(store.getRow("d_s2_startpoints", "record_id = ?", [judgment.record_id])?.["content_author"] ?? "");
    const authorModel = contentAuthor.startsWith("agent:") ? contentAuthor.slice("agent:".length) : contentAuthor;
    if (authorModel !== "" && authorModel === input.model) {
      errors.push(err("SAME_MODEL", judgment.record_id));
      continue;
    }
    const keyPoints = parseKeyPoints(row.key_points);
    // F5：记录 → 原文方向：每条关键结论都要有对照
    const missingKeyPoints = keyPoints.filter((keyPoint) => !judgment.key_points.some((entry) => entry.kp_id === keyPoint.kp_id));
    if (missingKeyPoints.length > 0) {
      errors.push(err("AUDIT_INCOMPLETE", judgment.record_id, { missing: missingKeyPoints.map((keyPoint) => keyPoint.kp_id) }));
      continue;
    }
    // F7：判断里的引文要能核验
    for (const entry of judgment.key_points) {
      if (entry.cite === null) continue;
      const source = store.readSources().find((candidate) => candidate.source_id === entry.cite?.source_id);
      if (source === undefined) {
        errors.push(err("NOT_FOUND", `${judgment.record_id}.${entry.kp_id}`));
        continue;
      }
      const found = findQuote(source.text, entry.cite.quote);
      if (found.kind === "not_found") errors.push(err("QUOTE_NOT_FOUND", `${judgment.record_id}.${entry.kp_id}`));
      if (found.kind === "ambiguous") errors.push(err("QUOTE_AMBIGUOUS", `${judgment.record_id}.${entry.kp_id}`));
    }
    // F5：原文 → 记录方向：没被引用的句子都要给结论
    const sources = new Map<string, string>();
    for (const keyPoint of keyPoints) if (keyPoint.cite !== null) if (!sources.has(keyPoint.cite.source_id)) {
      const source = store.readSources().find((candidate) => candidate.source_id === keyPoint.cite?.source_id);
      if (source !== undefined) sources.set(keyPoint.cite.source_id, source.text);
    }
    for (const [sourceId, text] of sources) {
      const sentences = splitSentences(text);
      const cited = new Set<number>();
      for (const keyPoint of keyPoints) {
        if (keyPoint.cite === null || keyPoint.cite.source_id !== sourceId) continue;
        const quote = keyPoint.cite.quote;
        sentences.forEach((sentence, index) => {
          if (sentence.includes(quote)) cited.add(index);
        });
      }
      const expected = sentences.map((_, index) => index + 1).filter((no) => !cited.has(no - 1));
      const provided = new Set(judgment.uncited.map((entry) => entry.sentence_no));
      const missing = expected.filter((no) => !provided.has(no));
      if (missing.length > 0) errors.push(err("AUDIT_INCOMPLETE", judgment.record_id, { source_id: sourceId, missing_sentences: missing }));
    }
  }
  if (errors.length > 0) return { ok: false, errors, accepted: [], proposals: [] };

  const events: NewEvent[] = input.judgments.map((judgment) => ({
    type: "judgment_recorded",
    actor: `agent:${input.model}`,
    at: AT(),
    payload: {
      record_id: judgment.record_id,
      content_version: judgment.content_version,
      run_id: runId,
      verdict: judgment.verdict,
      key_points: judgment.key_points.map((entry) => ({ kp_id: entry.kp_id, cite: entry.cite, verdict: entry.verdict })),
      uncited: judgment.uncited,
      note: judgment.note ?? "",
    },
  }));
  for (const proposal of input.proposals ?? []) {
    events.push({
      type: "proposal_submitted",
      actor: `agent:${input.model}`,
      at: AT(),
      payload: {
        proposal_id: proposal.proposal_id,
        run_id: runId,
        target: proposal.target,
        event: proposal.event,
        base_versions: proposal.base_versions,
        summary: proposal.summary,
        reason: proposal.reason,
        cites: proposal.cites,
      },
    });
  }
  store.appendEvents(events);
  return {
    ok: true,
    errors: [],
    accepted: input.judgments.map((judgment) => judgment.record_id),
    proposals: (input.proposals ?? []).map((proposal) => proposal.proposal_id),
  };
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
  if (run === null) throw new Error("复核不存在");
  const scope = run.scope === "全库" ? "全库" : (JSON.parse(run.scope) as string[]);
  const list = checklist(store, scope);
  const checked = checkedSet(store, runId);
  return {
    run_id: runId,
    checked: list.filter((recordId) => checked.has(recordId)).length,
    total: list.length,
    remaining: list.filter((recordId) => !checked.has(recordId)),
    finished: run.finished_seq !== null,
  };
}

export type FinishResult =
  | { readonly ok: true; readonly run_id: string }
  | { readonly ok: false; readonly errors: readonly ErrorDetail[] };

export function finish(store: Store, runId: string): FinishResult {
  const current = status(store, runId);
  if (current.remaining.length > 0) {
    return { ok: false, errors: [err("REVIEW_INCOMPLETE", runId, { remaining: current.remaining })] };
  }
  store.db.query("UPDATE review_runs SET finished_seq = ? WHERE run_id = ?").run(store.eventCount(), runId);
  return { ok: true, run_id: runId };
}
