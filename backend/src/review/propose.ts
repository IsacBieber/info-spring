/**
 * 复核里提出改动（规则总表 G1–G9）与接受前的重新检查（G11、G14、G15）。
 *
 * 提出时：一处改动一个操作（G1）；和工作日的写入走同一套 B、C 组检查；D 组“问人”的命中不拒绝，
 * 而是让这处改动归入“涉及你的决定”组（规则总表 2.1）；再查理由与引文（G5）、逐句对应与保真（G3a/G3b）、
 * 说明与改动一致（G4）、判重（G6）、拒绝过的改法（G7）、与待处理改动重叠（G9）。
 * 接受时：把改动里的事件还原成操作，按当前库再查一遍 B、C 组，不合法就不接受（库已经变了）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { ERRORS } from "../../../shared/schema/errors";
import { CommitRequestSchema, type ErrorDetail, type ProposalInput } from "../../../shared/schema/requests";
import { findQuote } from "../../../shared/text";
import type { Store } from "../store/store";
import { askedQuestions, runChecks, type CheckResult } from "../write/checks";
import { eventsFromPlans } from "../write/commit";
import { resolveRequest, type PlannedOp, type ResolvedRequest } from "../write/resolve";
import { checkAlignment, compareFidelity, missingInSummary, type FidelityResult, type SentenceGroup } from "./fidelity";
import { buildQueueContext, proposalFingerprint, statusOf, type InnerEvent } from "./proposals";

function err(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  return { code, at, reason: spec?.reason ?? "出错了", next: spec?.next ?? null, ...extras };
}

/** 修订的是哪段文字（G3 只对文字修订做逐句对应和保真比对）。 */
const TEXT_ASPECTS = /^(title|purpose|detail|key:.+)$/u;

function currentText(store: Store, recordId: string, aspect: string): string | null {
  const row = store.getRow("d_p1_records", "record_id = ?", [recordId]);
  if (row === null) return null;
  if (aspect === "title" || aspect === "purpose" || aspect === "detail") return String(row[aspect] ?? "");
  if (aspect.startsWith("key:")) {
    const kpId = aspect.slice("key:".length);
    try {
      const keyPoints = JSON.parse(String(row["key_points"] ?? "[]")) as Array<{ kp_id?: string; text?: string }>;
      const keyPoint = keyPoints.find((item) => item.kp_id === kpId);
      return keyPoint === undefined ? null : String(keyPoint.text ?? "");
    } catch {
      return null;
    }
  }
  return null;
}

function revisedText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") return (value as { text: string }).text;
  return null;
}

/** 修订文字时的保真比对；不是文字修订返回 null。 */
export function fidelityOf(before: string | null, after: string | null, map: readonly SentenceGroup[] | null): FidelityResult | null {
  if (before === null || after === null) return null;
  const aligned = checkAlignment(before, after, map ?? undefined);
  if (!aligned.ok) return null;
  return compareFidelity(before, after, aligned.groups);
}

/** 改动的目标记录：它改的是哪条（新建记录的目标是父记录，没有父就是它自己）。 */
function targetOf(op: PlannedOp): string {
  switch (op.op) {
    case "create":
      return op.parentId ?? op.recordId;
    case "supersede":
      return op.oldId;
    case "relate":
      return op.from;
    case "unrelate":
      return op.relationId;
    default:
      return op.recordId;
  }
}

export interface SubmitProposalsResult {
  readonly errors: ErrorDetail[];
  readonly warnings: ErrorDetail[];
  readonly events: NewEvent[];
  readonly proposalIds: string[];
}

function prefix(errors: readonly ErrorDetail[], from: string, to: string): ErrorDetail[] {
  return errors.map((item) => ({ ...item, at: item.at.startsWith(from) ? `${to}${item.at.slice(from.length)}` : item.at }));
}

export function submitProposals(input: {
  store: Store;
  runId: string;
  tokenReads: ReadonlyMap<string, number>;
  actor: string;
  proposals: readonly ProposalInput[];
  at: string;
}): SubmitProposalsResult {
  const { store } = input;
  const errors: ErrorDetail[] = [];
  const warnings: ErrorDetail[] = [];
  if (input.proposals.length === 0) return { errors, warnings, events: [], proposalIds: [] };

  // G1：一处改动一个操作。整批一起展开、一起检查，同批里新建的记录可以被后面的改动引用（B10）。
  const parsed = CommitRequestSchema.safeParse({ token: "review", ops: input.proposals.map((proposal) => proposal.op) });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { errors: [err("FORMAT_INVALID", `proposals.${issue?.path.join(".") ?? ""}`, { detail: issue?.message ?? "结构不对" })], warnings, events: [], proposalIds: [] };
  }
  let resolved: ResolvedRequest;
  try {
    resolved = resolveRequest(parsed.data, {
      actor: input.actor,
      at: input.at,
      allocateRecordId: () => store.nextRecordId(),
      allocateRelationId: () => store.nextRelationId(),
    });
  } catch (caught) {
    return { errors: [err("FORMAT_INVALID", "proposals", { detail: caught instanceof Error ? caught.message : "展开失败" })], warnings, events: [], proposalIds: [] };
  }
  const checks = runChecks({ request: resolved, store, tokenReads: input.tokenReads, fingerprint: "review", answers: {}, at: input.at });
  errors.push(...checks.errors.map((item) => ({ ...item, at: item.at.replace(/^ops\[(\d+)\]/u, "proposals[$1].op") })));
  if (errors.length > 0) return { errors, warnings, events: [], proposalIds: [] };
  const skipped = new Set(checks.skippedOpIndexes);
  warnings.push(...checks.warnings.map((item) => ({ ...item, at: item.at.replace(/^ops\[(\d+)\]/u, "proposals[$1]") })));

  const ctx = buildQueueContext(store);
  const open = ctx.proposals.filter((proposal) => {
    const status = statusOf(ctx, proposal);
    return status === "待处理" || status === "需先接受依赖";
  });
  const rejected = ctx.proposals.filter((proposal) => statusOf(ctx, proposal) === "已拒绝");
  const sources = new Map(store.readSources().map((source) => [source.source_id, source.text]));

  const events: NewEvent[] = [];
  const proposalIds: string[] = [];
  const batchAspects = new Map<string, number>();
  input.proposals.forEach((proposal, index) => {
    if (skipped.has(index)) return;
    const at = `proposals[${index}]`;
    const op = resolved.ops[index];
    if (op === undefined) return;
    const generated = eventsFromPlans({ ...resolved, ops: [op] }, store, { entry: "review", actor: input.actor, at: input.at }, new Set(), new Map()).events;
    const first = generated[0];
    if (first === undefined) return;
    const inner: InnerEvent = { type: first.type, payload: first.payload as unknown as Record<string, unknown> };
    const target = targetOf(op);

    // G5：每处改动要附理由和可核验的引文
    if (proposal.cites.length === 0) errors.push(err("CITE_REQUIRED", `${at}.cites`));
    proposal.cites.forEach((cite, citeIndex) => {
      const text = sources.get(cite.source);
      if (text === undefined) {
        errors.push(err("NOT_FOUND", `${at}.cites[${citeIndex}]`, { source: cite.source }));
        return;
      }
      const found = findQuote(text, cite.quote);
      if (found.kind === "not_found") errors.push(err("QUOTE_NOT_FOUND", `${at}.cites[${citeIndex}]`, { nearest: found.nearestSentence }));
      if (found.kind === "ambiguous") errors.push(err("QUOTE_AMBIGUOUS", `${at}.cites[${citeIndex}]`, { occurrences: found.count }));
    });

    // G3a / G3b / G4：文字修订要逐句对应；查出的每处含义差异，新旧值都要写进说明
    let before: string | null = null;
    let after: string | null = null;
    if (op.op === "revise" && TEXT_ASPECTS.test(op.aspect)) {
      before = currentText(store, op.recordId, op.aspect);
      after = revisedText(op.value);
      if (before !== null && after !== null) {
        const aligned = checkAlignment(before, after, proposal.sentence_map);
        if (!aligned.ok) {
          errors.push(err("NOT_SENTENCE_ALIGNED", `${at}.sentence_map`, { problem: aligned.error.problem, sentences: aligned.error.sentences ?? [] }));
        } else {
          const fidelity = compareFidelity(before, after, aligned.groups);
          const missing = missingInSummary(proposal.summary, fidelity.findings);
          if (missing.length > 0) errors.push(err("SUMMARY_MISMATCH", `${at}.summary`, { missing, findings: fidelity.findings.map((finding) => finding.message) }));
        }
      }
    }

    // G7：你拒绝过的同样改法不再提出；G6：队列里已有同样的待处理改动，直接丢弃
    const fingerprint = proposalFingerprint(target, inner);
    const rejectedBefore = rejected.find((other) => other.fingerprint === fingerprint);
    if (rejectedBefore !== undefined) {
      errors.push(err("REJECTED_BEFORE", at, { proposal: rejectedBefore.proposal_id, comment: ctx.decisions.get(rejectedBefore.proposal_id)?.comment ?? null }));
      return;
    }
    if (open.some((other) => other.fingerprint === fingerprint)) {
      warnings.push({ code: "DUPLICATE_DROPPED", at, reason: "队列里已有同样的待处理改动，这处没有重复收", next: null });
      return;
    }

    // G9：和一条待处理改动改同一处，要说明是基于它继续还是取代它
    const aspectKey = `${target}\u0000${inner.type === "content_revised" ? `content:${String(inner.payload["aspect"] ?? "")}` : inner.type}`;
    const overlapping = open.filter((other) => other.target === target && `${other.target}\u0000${other.events[0]?.type === "content_revised" ? other.aspect : other.events[0]?.type ?? ""}` === aspectKey);
    if (batchAspects.has(aspectKey)) {
      errors.push(err("PENDING_OVERLAP", at, { detail: `和同一批的 proposals[${batchAspects.get(aspectKey)}] 改同一处` }));
    }
    batchAspects.set(aspectKey, index);
    if (overlapping.length > 0) {
      const declared = proposal.overlap;
      if (declared === undefined || !overlapping.some((other) => other.proposal_id === declared.pending_id)) {
        errors.push(err("PENDING_OVERLAP", at, { pending: overlapping.map((other) => other.proposal_id) }));
      }
    } else if (proposal.overlap !== undefined && !open.some((other) => other.proposal_id === proposal.overlap?.pending_id)) {
      errors.push(err("PENDING_OVERLAP", `${at}.overlap`, { detail: "声明的待处理改动不存在或已处理" }));
    }

    const proposalId = store.nextProposalId();
    proposalIds.push(proposalId);
    events.push({
      type: "proposal_submitted",
      actor: input.actor,
      at: input.at,
      payload: {
        proposal_id: proposalId,
        run_id: input.runId,
        target,
        event: { type: first.type, payload: first.payload as unknown as Record<string, unknown> },
        ...(generated.length > 1 ? { events: generated.map((event) => ({ type: event.type, payload: event.payload as unknown as Record<string, unknown> })) } : {}),
        base_versions: {
          semantic: store.semanticVersion(target) ?? -1,
          position: Number(store.getRow("d_p2_versions", "record_id = ?", [target])?.["position_version"] ?? -1),
        },
        summary: proposal.summary,
        reason: proposal.reason,
        cites: proposal.cites.map((cite) => ({ source_id: cite.source, quote: cite.quote })),
        ...(proposal.sentence_map === undefined ? {} : { sentence_map: proposal.sentence_map }),
        ...(proposal.overlap === undefined ? {} : { overlap: proposal.overlap }),
        ...(before === null ? {} : { before }),
        ...(after === null ? {} : { after }),
      },
    });
  });
  if (errors.length > 0) return { errors, warnings, events: [], proposalIds: [] };
  return { errors, warnings, events, proposalIds };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 把改动里的记录事件还原成操作（接受前按当前库重新检查用）。 */
export function plannedFromEvent(event: InnerEvent, actor: string, at: string): PlannedOp | null {
  const payload = event.payload;
  const base = { actor, at };
  switch (event.type) {
    case "record_created": {
      const keyPoints = Array.isArray(payload["key_points"]) ? (payload["key_points"] as Array<{ kp_id: string; text: string; cite?: { source_id: string; quote: string } }>) : [];
      const rootState = payload["root_state"] as { goal: string; progress: string; basis: Array<{ record_id: string; semantic_version: number }> } | undefined;
      return {
        ...base,
        op: "create",
        recordId: str(payload["record_id"]),
        tempName: null,
        parentId: typeof payload["parent_id"] === "string" ? payload["parent_id"] : null,
        title: str(payload["title"]),
        purpose: str(payload["purpose"]),
        keyPoints: keyPoints.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, ...(keyPoint.cite === undefined ? {} : { cite: keyPoint.cite }) })),
        detail: str(payload["detail"]),
        rootState: rootState === undefined ? null : { goal: rootState.goal, progress: rootState.progress, basis: rootState.basis },
        sourceIds: [...new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))],
        dupNotes: Array.isArray(payload["dup_notes"]) ? (payload["dup_notes"] as Array<{ record_id: string; note: string }>) : [],
      };
    }
    case "content_revised":
      return { ...base, op: "revise", recordId: str(payload["record_id"]), aspect: str(payload["aspect"]), value: payload["value"] ?? null };
    case "record_moved":
      return { ...base, op: "move", recordId: str(payload["record_id"]), newParentId: typeof payload["new_parent_id"] === "string" ? payload["new_parent_id"] : null };
    case "record_superseded":
      return {
        ...base,
        op: "supersede",
        oldId: str(payload["old_id"]),
        newId: str(payload["new_id"]),
        children: Array.isArray(payload["children"]) ? (payload["children"] as Array<{ child_id: string; to: "new" | "stay" }>) : [],
      };
    case "relation_added":
      return {
        ...base,
        op: "relate",
        relationId: str(payload["relation_id"]),
        type: payload["type"] as "支持" | "矛盾" | "引用" | "相关",
        from: str(payload["from"]),
        to: str(payload["to"]),
        reason: str(payload["reason"]),
        cite: (payload["cite"] as { source_id: string; quote: string } | undefined) ?? null,
      };
    case "relation_withdrawn":
      return { ...base, op: "unrelate", relationId: str(payload["relation_id"]), reason: str(payload["reason"]) };
    case "decision_marked":
    case "decision_unmarked":
      return { ...base, op: "mark_decision", recordId: str(payload["record_id"]), marked: event.type === "decision_marked" };
    case "root_state_updated":
      return {
        ...base,
        op: "update_root_state",
        recordId: str(payload["record_id"]),
        goal: str(payload["goal"]),
        progress: str(payload["progress"]),
        basis: Array.isArray(payload["basis"]) ? (payload["basis"] as Array<{ record_id: string; semantic_version: number }>) : [],
      };
    default:
      return null;
  }
}

/**
 * 接受前按当前库重新检查（G14）：B 组的存在、成环、取代检查和 C 组的写作检查都再跑一遍。
 * 令牌按当前版本构造（接受者是你，“读过”的前提由“需重新检查”状态保证），D 组不问你。
 */
export function recheck(store: Store, ops: readonly PlannedOp[], actor: string, at: string): CheckResult {
  const referenced = new Set<string>();
  for (const op of ops) {
    for (const value of Object.values(op)) if (typeof value === "string" && store.semanticVersion(value) !== null) referenced.add(value);
    if (op.op === "supersede") for (const child of op.children) referenced.add(child.child_id);
    if (op.op === "update_root_state") for (const basis of op.basis) referenced.add(basis.record_id);
    if (op.op === "unrelate") {
      const relation = store.getRow("d_p7_relations", "relation_id = ?", [op.relationId]);
      if (relation !== null) {
        referenced.add(String(relation["from_id"] ?? ""));
        referenced.add(String(relation["to_id"] ?? ""));
      }
    }
  }
  const tokenReads = new Map<string, number>();
  for (const id of referenced) {
    const version = store.semanticVersion(id);
    if (version !== null) tokenReads.set(id, version);
  }
  return runChecks({
    request: { actor, at, sourcePlans: [], ops, createdByTemp: new Map() },
    store,
    tokenReads,
    fingerprint: "accept",
    answers: {},
    at,
  });
}

/** 一处改动“涉及你的决定”（G2 第一组）：按当前库，Agent 做这件事会不会被要求问你。 */
export function involvesUser(store: Store, event: InnerEvent, submitter: string, at: string): boolean {
  const op = plannedFromEvent(event, submitter, at);
  if (op === null) return false;
  if (event.type === "decision_marked" || event.type === "decision_unmarked") return true;
  const actor = submitter.startsWith("agent:") ? submitter : "agent:unknown";
  return askedQuestions(store, { actor, at, sourcePlans: [], ops: [op], createdByTemp: new Map() }).length > 0;
}
