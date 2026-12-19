/**
 * 复核里提出改动（规则总表 G1–G9）与接受前的重新检查（G11、G14、G15）。
 *
 * 提出时：一处改动一个操作（G1），和工作日写入走同一张规则表；D 组“问人”的命中不拒绝，
 * 而是让这处改动归进“涉及你的决定”组（规则总表 2.1）。另查理由与引文（G5）、逐句对应与保真（G3a/G3b）、
 * 说明与改动一致（G4）、判重（G6）、拒绝过的改法（G7）、与待处理改动重叠（G9）。
 * 接受时：把改动里的事件还原成操作，按当前库再跑一遍规则表，不合法就不接受（库已经变了）。
 */
import type { NewEvent, ReviewGoal } from "../../../shared/schema/events";
import { CommitRequestSchema, type ErrorDetail, type ProposalInput } from "../../../shared/schema/requests";
import { findQuote } from "../../../shared/text";
import type { LibraryState } from "../engine/state";
import type { Library } from "../engine/library";
import { CheckContext, revisedText } from "../rules/context";
import { resolveRequest, type PlannedOp, type ResolvedRequest } from "../rules/plan";
import { errorDetail, runRules, RULES, type CheckResult } from "../rules/registry";
import { eventsFromPlans } from "./events";
import { checkAlignment, compareFidelity, missingInSummary, type FidelityResult, type SentenceGroup } from "./fidelity";
import { isOpen, loadQueue, proposalFingerprint, statusOf, type InnerEvent } from "./proposals";

/** G3 只对文字修订做逐句对应和保真比对。 */
const TEXT_ASPECTS = /^(title|purpose|detail|key:.+)$/u;

function currentText(state: LibraryState, recordId: string, aspect: string): string | null {
  const record = state.records.get(recordId);
  if (record === undefined) return null;
  if (aspect === "title" || aspect === "purpose" || aspect === "detail") return record[aspect];
  if (aspect.startsWith("key:")) return record.keyPoints.find((keyPoint) => keyPoint.kp_id === aspect.slice(4))?.text ?? null;
  return null;
}

/** 文字修订的保真比对；对应写得不对或不是文字修订时返回 null。 */
export function fidelityOf(before: string | null, after: string | null, map: readonly SentenceGroup[] | null): FidelityResult | null {
  if (before === null || after === null) return null;
  const aligned = checkAlignment(before, after, map ?? undefined);
  return aligned.ok ? compareFidelity(before, after, aligned.groups) : null;
}

/** 改动的目标：改的是哪条记录（新建的目标是父记录，没有父就是它自己）。 */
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
  readonly ids: string[];
}

const EMPTY: SubmitProposalsResult = { errors: [], warnings: [], events: [], ids: [] };

export function submitProposals(input: {
  library: Library;
  runId: string;
  tokenReads: ReadonlyMap<string, number>;
  actor: string;
  at: string;
  proposals: readonly ProposalInput[];
  /** 提出它的复核目标（F13）；不写按“可信”。 */
  goal?: ReviewGoal;
}): SubmitProposalsResult {
  const goal = input.goal ?? "可信";
  const { library } = input;
  if (input.proposals.length === 0) return EMPTY;
  const state = library.state;
  const fail = (errors: ErrorDetail[]): SubmitProposalsResult => ({ ...EMPTY, errors });

  // G1：一处改动一个操作。整批一起展开、一起检查，同批里新建的记录可以被后面的改动引用（B10）
  const parsed = CommitRequestSchema.safeParse({ token: "review", ops: input.proposals.map((proposal) => proposal.op) });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail([errorDetail("FORMAT_INVALID", `proposals.${issue?.path.join(".") ?? ""}`, { detail: issue?.message ?? "结构不对" })]);
  }
  let resolved: ResolvedRequest;
  try {
    resolved = resolveRequest(parsed.data, { actor: input.actor, at: input.at, allocateRecordId: () => library.nextRecordId(), allocateRelationId: () => library.nextRelationId() });
  } catch (caught) {
    return fail([errorDetail("FORMAT_INVALID", "proposals", { detail: caught instanceof Error ? caught.message : "展开失败" })]);
  }
  const checks = runRules(new CheckContext(state, library.ledger, resolved, { tokenReads: input.tokenReads, actor: input.actor, answers: {} }));
  const rename = (item: ErrorDetail, suffix: string): ErrorDetail => ({ ...item, at: item.at.replace(/^ops\[(\d+)\]/u, `proposals[$1]${suffix}`) });
  if (checks.errors.length > 0) return fail(checks.errors.map((item) => rename(item, ".op")));
  const warnings = checks.warnings.map((item) => rename(item, ""));

  const queue = loadQueue(state);
  // G6、G7、G9 只与提交前的队列比较。同一批中的重叠仍用 batchAspects 单独检查。
  const openIds = new Set<string>();
  const openFingerprints = new Set<string>();
  const pendingByAspect = new Map<string, string[]>();
  const rejected = new Map<string, string>();
  for (const proposal of queue.proposals) {
    const status = statusOf(queue, proposal);
    if (isOpen(status)) {
      openIds.add(proposal.id);
      openFingerprints.add(proposal.fingerprint);
      const type = proposal.events[0]?.type ?? "";
      const aspect = proposal.target + "\u0000" + (type === "content_revised" ? proposal.aspect : type);
      const pending = pendingByAspect.get(aspect) ?? [];
      pending.push(proposal.id);
      pendingByAspect.set(aspect, pending);
    } else if (status === "已拒绝" && !rejected.has(proposal.fingerprint)) {
      rejected.set(proposal.fingerprint, proposal.id);
    }
  }
  const errors: ErrorDetail[] = [];
  const events: NewEvent[] = [];
  const ids: string[] = [];
  const batchAspects = new Map<string, number>();

  input.proposals.forEach((proposal, index) => {
    if (checks.skipped.has(index)) return;
    const at = `proposals[${index}]`;
    const op = resolved.ops[index];
    if (op === undefined) return;
    const generated = eventsFromPlans({ ...resolved, ops: [op], sourcePlans: [] }, { actor: input.actor, at: input.at });
    const first = generated[0];
    if (first === undefined) return;
    const inner: InnerEvent = { type: first.type, payload: first.payload as unknown as Record<string, unknown> };
    const target = targetOf(op);

    // G5：可信目标的改动要附可核验的引文；好找、好读成体系不改事实，引文可不附，附了照样核验
    if (goal === "可信" && proposal.cites.length === 0) errors.push(errorDetail("CITE_REQUIRED", `${at}.cites`));
    proposal.cites.forEach((cite, citeIndex) => {
      const text = state.sources.get(cite.source)?.text;
      if (text === undefined) {
        errors.push(errorDetail("NOT_FOUND", `${at}.cites[${citeIndex}]`, { source: cite.source }));
        return;
      }
      const found = findQuote(text, cite.quote);
      if (found.kind === "not_found") errors.push(errorDetail("QUOTE_NOT_FOUND", `${at}.cites[${citeIndex}]`, { nearest: found.nearestSentence }));
      if (found.kind === "ambiguous") errors.push(errorDetail("QUOTE_AMBIGUOUS", `${at}.cites[${citeIndex}]`, { occurrences: found.count }));
    });

    // G3a / G3b / G4：文字修订要逐句对应；查出的每处含义差异，新旧值都要写进说明
    let before: string | null = null;
    let after: string | null = null;
    if (op.op === "revise" && TEXT_ASPECTS.test(op.aspect)) {
      before = currentText(state, op.recordId, op.aspect);
      after = revisedText(op.value) ?? null;
      if (before !== null && after !== null) {
        const aligned = checkAlignment(before, after, proposal.sentence_map);
        if (!aligned.ok) {
          errors.push(errorDetail("NOT_SENTENCE_ALIGNED", `${at}.sentence_map`, { problem: aligned.error.problem, sentences: aligned.error.sentences ?? [] }));
        } else {
          const fidelity = compareFidelity(before, after, aligned.groups);
          const missing = missingInSummary(proposal.summary, fidelity.findings);
          if (missing.length > 0) errors.push(errorDetail("SUMMARY_MISMATCH", `${at}.summary`, { missing, findings: fidelity.findings.map((finding) => finding.message) }));
        }
      }
    }

    // G7：拒绝过的同样改法不再提；G6：队列里已有同样的待处理改动，直接丢弃
    const fingerprint = proposalFingerprint(target, inner);
    const rejectedBefore = rejected.get(fingerprint);
    if (rejectedBefore !== undefined) {
      errors.push(errorDetail("REJECTED_BEFORE", at, { proposal: rejectedBefore, comment: queue.decisions.get(rejectedBefore)?.comment ?? null }));
      return;
    }
    if (openFingerprints.has(fingerprint)) {
      warnings.push({ code: "DUPLICATE_DROPPED", at, reason: "队列里已有同样的待处理改动，这处没有重复收", next: null });
      return;
    }

    // G9：和一条待处理改动改同一处，要说明是基于它继续还是取代它
    const aspect = `${target}\u0000${inner.type === "content_revised" ? `content:${String(inner.payload["aspect"] ?? "")}` : inner.type}`;
    const overlapping = pendingByAspect.get(aspect) ?? [];
    if (batchAspects.has(aspect)) errors.push(errorDetail("PENDING_OVERLAP", at, { detail: `和同一批的 proposals[${batchAspects.get(aspect)}] 改同一处` }));
    batchAspects.set(aspect, index);
    if (overlapping.length > 0) {
      if (proposal.overlap === undefined || !overlapping.includes(proposal.overlap.pending_id)) {
        errors.push(errorDetail("PENDING_OVERLAP", at, { pending: overlapping }));
      }
    } else if (proposal.overlap !== undefined && !openIds.has(proposal.overlap.pending_id)) {
      errors.push(errorDetail("PENDING_OVERLAP", `${at}.overlap`, { detail: "声明的待处理改动不存在或已处理" }));
    }

    const id = library.nextProposalId();
    ids.push(id);
    const record = state.records.get(target);
    events.push({
      type: "proposal_submitted",
      actor: input.actor,
      at: input.at,
      payload: {
        proposal_id: id,
        run_id: input.runId,
        target,
        event: inner,
        ...(generated.length > 1 ? { events: generated.map((event) => ({ type: event.type, payload: event.payload as unknown as Record<string, unknown> })) } : {}),
        base_versions: { semantic: record?.semantic ?? -1, position: record?.position ?? -1 },
        summary: proposal.summary,
        reason: proposal.reason,
        cites: proposal.cites.map((cite) => ({ source_id: cite.source, quote: cite.quote })),
        ...(proposal.sentence_map === undefined ? {} : { sentence_map: proposal.sentence_map }),
        ...(proposal.overlap === undefined ? {} : { overlap: proposal.overlap }),
        ...(before === null ? {} : { before }),
        ...(after === null ? {} : { after }),
        goal,
      },
    });
  });
  return errors.length > 0 ? fail(errors) : { errors, warnings, events, ids };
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
      const keyPoints = (payload["key_points"] as Array<{ kp_id: string; text: string; cite?: { source_id: string; quote: string } }> | undefined) ?? [];
      const rootState = payload["root_state"] as { goal: string; progress: string; basis: Array<{ record_id: string; semantic_version: number }> } | undefined;
      return {
        ...base,
        op: "create",
        recordId: str(payload["record_id"]),
        tempName: null,
        parentId: typeof payload["parent_id"] === "string" ? payload["parent_id"] : null,
        title: str(payload["title"]),
        purpose: str(payload["purpose"]),
        keyPoints,
        detail: str(payload["detail"]),
        rootState: rootState ?? null,
        sourceIds: [...new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))],
        dupNotes: (payload["dup_notes"] as Array<{ record_id: string; note: string }> | undefined) ?? [],
      };
    }
    case "content_revised":
      return { ...base, op: "revise", recordId: str(payload["record_id"]), aspect: str(payload["aspect"]), value: payload["value"] ?? null };
    case "record_moved":
      return { ...base, op: "move", recordId: str(payload["record_id"]), newParentId: typeof payload["new_parent_id"] === "string" ? payload["new_parent_id"] : null };
    case "record_superseded":
      return { ...base, op: "supersede", oldId: str(payload["old_id"]), newId: str(payload["new_id"]), children: (payload["children"] as Array<{ child_id: string; to: "new" | "stay" }> | undefined) ?? [] };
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
      return { ...base, op: "update_root_state", recordId: str(payload["record_id"]), goal: str(payload["goal"]), progress: str(payload["progress"]), basis: (payload["basis"] as Array<{ record_id: string; semantic_version: number }> | undefined) ?? [] };
    default:
      return null;
  }
}

/** 当前版本构成的“令牌”：接受者是你，“读过”的前提由“需重新检查”的状态保证。 */
function currentReads(state: LibraryState, ops: readonly PlannedOp[]): Map<string, number> {
  const reads = new Map<string, number>();
  const add = (id: string): void => {
    const version = state.records.get(id)?.semantic;
    if (version !== undefined) reads.set(id, version);
  };
  for (const op of ops) {
    for (const value of Object.values(op)) if (typeof value === "string") add(value);
    if (op.op === "supersede") for (const child of op.children) add(child.child_id);
    if (op.op === "update_root_state") for (const basis of op.basis) add(basis.record_id);
    if (op.op === "unrelate") {
      const relation = state.relations.get(op.relationId);
      if (relation !== undefined) for (const end of [relation.from, relation.to]) add(end);
    }
  }
  return reads;
}

/** 接受前按当前库重新检查（G14）。返回检查结果和读集的键。 */
export function recheck(library: Library, ops: readonly PlannedOp[], actor: string, at: string): CheckResult & { readKeys: string[] } {
  const ctx = new CheckContext(library.state, library.ledger, { actor, at, sourcePlans: [], ops, createdByTemp: new Map() }, {
    tokenReads: currentReads(library.state, ops),
    actor,
    answers: {},
  });
  return { ...runRules(ctx), readKeys: ctx.readKeys() };
}

/** 一处改动“涉及你的决定”（G2 第一组）：按当前库，Agent 做这件事会不会被要求问你。只跑 D 组。 */
export function involvesUser(library: Library, event: InnerEvent, submitter: string, at: string): boolean {
  if (event.type === "decision_marked" || event.type === "decision_unmarked") return true;
  const op = plannedFromEvent(event, submitter, at);
  if (op === null) return false;
  const actor = submitter.startsWith("agent:") ? submitter : "agent:unknown";
  const ctx = new CheckContext(library.state, library.ledger, { actor, at, sourcePlans: [], ops: [op], createdByTemp: new Map() }, {
    tokenReads: currentReads(library.state, [op]),
    actor,
    answers: {},
  });
  return RULES.filter((rule) => rule.group === "D").some((rule) => rule.check(ctx).some((finding) => finding.kind === "question"));
}
