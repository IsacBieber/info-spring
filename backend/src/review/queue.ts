/**
 * 评审队列、决定与回滚（M7；规则总表 G 组，事件与派生值 3.5）。
 * 队列状态全部从事件现算；决定写成 review_decided 事件；接受时把改动内事件原样追加（via=改动编号）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import type { ErrorDetail } from "../../../shared/schema/requests";
import { ERRORS } from "../../../shared/schema/errors";
import type { Store } from "../store/store";

const AT = (): string => new Date().toISOString();

function err(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  return { code, at, reason: spec?.reason ?? "出错了", next: spec?.next ?? null, ...extras };
}

export type ProposalStatus =
  | "待处理"
  | "已接受"
  | "已拒绝"
  | "已失效（被取代）"
  | "已失效（依赖被拒）"
  | "需重新检查"
  | "需先接受依赖";

export interface ProposalView {
  readonly proposal_id: string;
  readonly run_id: string;
  readonly target: string;
  readonly kind: string;
  readonly group: string;
  readonly status: ProposalStatus;
  readonly dependencies: string[];
  readonly seq: number;
  readonly summary: string;
  readonly submitter: string;
}

interface ProposalRow {
  proposal_id: string;
  run_id: string;
  target: string;
  eventType: string;
  payload: Record<string, unknown>;
  baseVersions: Record<string, number>;
  summary: string;
  seq: number;
  submitter: string;
  overlap: { pending_id?: string; mode?: string } | null;
}

interface DecisionRow {
  decisionId: string;
  proposalId: string;
  decision: "接受" | "拒绝" | "修改后接受" | "二选一";
  seq: number;
  editedValue?: string;
  keptRecord?: string;
}

interface DecidedUndone {
  decision: DecisionRow;
  undone: boolean;
}

function loadProposals(store: Store): ProposalRow[] {
  const proposals: ProposalRow[] = [];
  for (const event of store.readEvents()) {
    if (event.type !== "proposal_submitted") continue;
    const payload = event.payload;
    const inner =
      payload["event"] !== undefined && typeof payload["event"] === "object" && payload["event"] !== null
        ? (payload["event"] as { type?: unknown; payload?: Record<string, unknown> })
        : { type: undefined, payload: {} };
    proposals.push({
      proposal_id: String(payload["proposal_id"] ?? ""),
      run_id: String(payload["run_id"] ?? ""),
      target: String(payload["target"] ?? ""),
      eventType: String(inner.type ?? ""),
      payload: inner.payload ?? {},
      baseVersions: (payload["base_versions"] as Record<string, number> | undefined) ?? {},
      summary: String(payload["summary"] ?? ""),
      seq: event.seq,
      submitter: event.actor,
      overlap: (payload["overlap"] as { pending_id?: string; mode?: string } | undefined) ?? null,
    });
  }
  return proposals;
}

function loadDecisions(store: Store): Map<string, DecidedUndone> {
  const decisions = new Map<string, DecisionRow>();
  const undoneDecisions = new Set<string>();
  for (const event of store.readEvents()) {
    if (event.type === "review_decided") {
      const proposalId = String(event.payload["proposal_id"] ?? "");
      decisions.set(proposalId, {
        decisionId: event.id,
        proposalId,
        decision: event.payload["decision"] as DecisionRow["decision"],
        seq: event.seq,
      });
    }
    if (event.type === "review_undone") undoneDecisions.add(String(event.payload["decision_id"] ?? ""));
  }
  const result = new Map<string, DecidedUndone>();
  for (const [proposalId, decision] of decisions) {
    result.set(proposalId, { decision, undone: undoneDecisions.has(decision.decisionId) });
  }
  return result;
}

function currentVersions(store: Store, recordId: string): { semantic: number; position: number } | null {
  const versions = store.getRow("d_p2_versions", "record_id = ?", [recordId]);
  if (versions === null) return null;
  return { semantic: Number(versions["semantic_version"] ?? 0), position: Number(versions["position_version"] ?? 0) };
}

function dependenciesOf(proposals: readonly ProposalRow[], proposal: ProposalRow): string[] {
  const deps: string[] = [];
  if (proposal.overlap?.pending_id !== undefined) deps.push(proposal.overlap.pending_id);
  for (const other of proposals) {
    if (other.proposal_id === proposal.proposal_id || other.seq >= proposal.seq) continue;
    const createdRecord = other.payload["record_id"];
    if (typeof createdRecord === "string" && createdRecord === proposal.target) deps.push(other.proposal_id);
  }
  return deps;
}

function groupOf(store: Store, proposal: ProposalRow): string {
  const marked = store.getRow("d_p8_decisions", "record_id = ?", [proposal.target]);
  if (Number(marked?.["marked"] ?? 0) === 1) return "涉及你的决定";
  switch (proposal.eventType) {
    case "record_moved":
      return "位置变动";
    case "record_created":
      return "新建";
    case "relation_added":
    case "relation_withdrawn":
      return "关联";
    case "decision_marked":
    case "decision_unmarked":
      return "决定";
    case "record_superseded":
      return "取代";
    default:
      return "含义变动";
  }
}

function statusOf(store: Store, proposals: readonly ProposalRow[], decisions: Map<string, DecidedUndone>, proposal: ProposalRow): ProposalStatus {
  const decision = decisions.get(proposal.proposal_id);
  if (decision !== undefined) {
    if (decision.undone) return "待处理";
    return decision.decision.decision === "拒绝" ? "已拒绝" : "已接受";
  }
  // 被后来的“取代”方式覆盖
  for (const other of proposals) {
    if (other.seq <= proposal.seq) continue;
    if (other.overlap?.pending_id === proposal.proposal_id && other.overlap?.mode === "取代") {
      if (decisions.get(other.proposal_id)?.decision.decision !== "拒绝") return "已失效（被取代）";
    }
  }
  const deps = dependenciesOf(proposals, proposal);
  for (const depId of deps) {
    const state = decisions.get(depId);
    if (state?.decision.decision === "拒绝") return "已失效（依赖被拒）";
  }
  const baseVersion = proposal.baseVersions[proposal.target];
  const current = currentVersions(store, proposal.target);
  if (typeof baseVersion === "number" && current !== null && current.semantic !== baseVersion) return "需重新检查";
  for (const depId of deps) {
    const state = decisions.get(depId);
    if (state === undefined || state.undone) return "需先接受依赖";
  }
  return "待处理";
}

/** 当前评审队列（排序：依赖在前，然后按组的重要程度、提出时间）。 */
export function queue(store: Store): ProposalView[] {
  const proposals = loadProposals(store);
  const decisions = loadDecisions(store);
  const groupPriority: Record<string, number> = {
    涉及你的决定: 0,
    位置变动: 1,
    含义变动: 2,
    取代: 3,
    新建: 4,
    关联: 5,
    决定: 6,
  };
  const views = proposals.map((proposal) => ({
    proposal_id: proposal.proposal_id,
    run_id: proposal.run_id,
    target: proposal.target,
    kind: proposal.eventType,
    group: groupOf(store, proposal),
    status: statusOf(store, proposals, decisions, proposal),
    dependencies: dependenciesOf(proposals, proposal),
    seq: proposal.seq,
    summary: proposal.summary,
    submitter: proposal.submitter,
  }));
  const bySeq = new Map(views.map((view) => [view.seq, view]));
  const ordered: ProposalView[] = [];
  const visited = new Set<string>();
  const visit = (view: ProposalView): void => {
    if (visited.has(view.proposal_id)) return;
    visited.add(view.proposal_id);
    for (const depId of view.dependencies) {
      const dep = views.find((candidate) => candidate.proposal_id === depId);
      if (dep !== undefined) visit(dep);
    }
    ordered.push(view);
    void bySeq;
  };
  for (const view of [...views].sort((left, right) => (groupPriority[left.group] ?? 9) - (groupPriority[right.group] ?? 9) || left.seq - right.seq)) {
    visit(view);
  }
  return ordered;
}

export interface DecideResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly decision_id?: string | undefined;
  readonly events?: number[] | undefined;
}

export interface DecideOptions {
  readonly editedValue?: string;
  readonly keptRecord?: string;
  readonly notContradiction?: boolean;
}

function innerEvent(store: Store, proposal: ProposalRow, actor: string, options: DecideOptions, via: string): NewEvent | null {
  const payload = { ...(proposal.payload as Record<string, unknown>) };
  if (payload["record_id"] === undefined && typeof payload["record"] === "string") {
    payload["record_id"] = payload["record"];
  }
  if (options.editedValue !== undefined) payload["value"] = options.editedValue;
  const type = proposal.eventType;
  if (type === "record_created") {
    return { type, actor, at: AT(), payload: payload as never, via } as NewEvent;
  }
  if (type === "content_revised" || type === "record_moved" || type === "relation_added" || type === "relation_withdrawn" || type === "record_superseded" || type === "decision_marked" || type === "decision_unmarked" || type === "root_state_updated") {
    return { type, actor, at: AT(), payload: payload as never, via } as NewEvent;
  }
  void store;
  return null;
}

/** 决定：接受 / 拒绝 / 修改后接受 / 矛盾项二选一（G10–G17），返回新事件序号。 */
export function decide(store: Store, proposalId: string, decision: "接受" | "拒绝" | "修改后接受" | "二选一", options: DecideOptions = {}): DecideResult {
  const proposals = loadProposals(store);
  const decisions = loadDecisions(store);
  const proposal = proposals.find((candidate) => candidate.proposal_id === proposalId);
  if (proposal === undefined) return { ok: false, errors: [err("NOT_FOUND", proposalId)] };
  const status = statusOf(store, proposals, decisions, proposal);
  if (status === "需重新检查") return { ok: false, errors: [err("REVIEW_STALE", proposalId)] };
  if (status === "需先接受依赖") return { ok: false, errors: [err("DEP_NOT_ACCEPTED", proposalId)] };
  if (status !== "待处理") return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: `改动状态是 ${status}` })] };

  const events: NewEvent[] = [];
  const actor = decision === "修改后接受" ? "user" : proposal.submitter;
  if (decision === "接受" || decision === "修改后接受") {
    const event = innerEvent(store, proposal, actor, options, proposalId);
    if (event === null) return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "不支持的改动类型" })] };
    events.push(event);
  }
  if (decision === "二选一") {
    const relationId = proposal.payload["relation_id"];
    if (options.notContradiction === true) {
      if (typeof relationId !== "string") return { ok: false, errors: [err("NOT_FOUND", proposalId)] };
      events.push({ type: "relation_withdrawn", actor: "user", at: AT(), payload: { relation_id: relationId, reason: "评审：两条不矛盾" } });
    } else if (options.keptRecord !== undefined) {
      const from = String(proposal.payload["from"] ?? "");
      const to = String(proposal.payload["to"] ?? "");
      const other = options.keptRecord === from ? to : from;
      events.push({
        type: "record_superseded",
        actor: "user",
        at: AT(),
        payload: { old_id: other, new_id: options.keptRecord, children: [] },
      });
    } else {
      return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "二选一缺少保留项" })] };
    }
  }
  events.push({
    type: "review_decided",
    actor: "user",
    at: AT(),
    payload: {
      proposal_id: proposalId,
      decision,
      ...(options.editedValue === undefined ? {} : { edited_value: options.editedValue }),
      ...(options.keptRecord === undefined ? {} : { kept_record: options.keptRecord }),
    },
  });
  const seqs = store.appendEvents(events);
  const decisionEvent = store.readEvents().at(-1);
  return { ok: true, errors: [], decision_id: decisionEvent?.id, events: seqs };
}

/** 整组接受（G16）：只对位置变动组，且组内全部“待处理”、依赖都已接受。 */
export function acceptGroup(store: Store, group: string): DecideResult {
  if (group !== "位置变动") return { ok: false, errors: [err("GROUP_NOT_CLEAN", group, { detail: "整组接受只对位置变动组开放" })] };
  const items = queue(store).filter((view) => view.group === group && view.status === "待处理");
  if (items.length === 0) return { ok: false, errors: [err("GROUP_NOT_CLEAN", group)] };
  const events: NewEvent[] = [];
  for (const view of items) {
    const proposals = loadProposals(store);
    const proposal = proposals.find((candidate) => candidate.proposal_id === view.proposal_id);
    if (proposal === undefined) return { ok: false, errors: [err("NOT_FOUND", view.proposal_id)] };
    const event = innerEvent(store, proposal, proposal.submitter, {}, proposal.proposal_id);
    if (event !== null) events.push(event);
    events.push({ type: "review_decided", actor: "user", at: AT(), payload: { proposal_id: view.proposal_id, decision: "接受" } });
  }
  const seqs = store.appendEvents(events);
  return { ok: true, errors: [], events: seqs };
}

/** 回滚（G18）：撤回已接受的改动 = 那些事件作废 + 派生表按作废后的日志重建。 */
export function undo(store: Store, decisionId: string, closure?: readonly number[]): DecideResult {
  const decisionEvent = store.readEvents().find((event) => event.id === decisionId && event.type === "review_decided");
  if (decisionEvent === undefined) return { ok: false, errors: [err("NOT_FOUND", decisionId)] };
  const proposalId = String(decisionEvent.payload["proposal_id"] ?? "");
  const accepted = store.readEvents().filter((event) => event.via === proposalId);
  if (accepted.length === 0) return { ok: false, errors: [err("FORMAT_INVALID", decisionId, { detail: "没有找到这次接受写入的事件" })] };
  const acceptedSeqs = new Set(accepted.map((event) => event.seq));
  const written = new Set<string>();
  const rwsets = store.db
    .query("SELECT seq, reads, writes FROM rwsets")
    .all() as Array<{ seq: number; reads: string; writes: string }>;
  let usedRwsets = false;
  for (const row of rwsets) {
    if (!acceptedSeqs.has(row.seq)) continue;
    usedRwsets = true;
    for (const id of JSON.parse(row.writes) as string[]) written.add(id);
  }
  if (!usedRwsets) {
    for (const event of accepted) {
      for (const value of Object.values(event.payload)) {
        if (typeof value === "string" && /^[rg]\d+|^rel\d+/.test(value)) written.add(value);
      }
    }
  }
  const closureSeqs = usedRwsets
    ? [...new Set(rwsets
        .filter((row) => row.seq > decisionEvent.seq && !acceptedSeqs.has(row.seq))
        .filter((row) => (JSON.parse(row.reads) as string[]).some((id) => written.has(id)) || (JSON.parse(row.writes) as string[]).some((id) => written.has(id)))
        .map((row) => row.seq))]
    : store
        .readEvents()
        .filter((event) => event.seq > decisionEvent.seq && event.via !== proposalId)
        .filter((event) => Object.values(event.payload).some((value) => typeof value === "string" && written.has(value)))
        .map((event) => event.seq);
  if (closureSeqs.length > 0) {
    const provided = new Set(closure ?? []);
    const matches = closureSeqs.every((seq) => provided.has(seq)) && provided.size === closureSeqs.length;
    if (!matches) {
      return { ok: false, errors: [err("UNDO_BLOCKED", decisionId, { events: closureSeqs })] };
    }
  }
  const undoEvent = store.appendEvents([
    { type: "review_undone", actor: "user", at: AT(), payload: { decision_id: decisionId } },
  ])[0];
  if (undoEvent === undefined) return { ok: false, errors: [err("INTERNAL" as never as string, "undo")] };
  const existing = new Set<number>((store.db.query("SELECT seq FROM voided").all() as Array<{ seq: number }>).map((row) => row.seq));
  for (const seq of [...accepted.map((event) => event.seq), ...closureSeqs]) {
    if (!existing.has(seq)) {
      store.db.query("INSERT INTO voided (seq, voided_by) VALUES (?, ?)").run(seq, undoEvent);
      existing.add(seq);
    }
  }
  store.rebuildDerived(existing);
  return { ok: true, errors: [], decision_id: decisionId };
}

export interface TimelineRow {
  readonly run_id: string;
  readonly started_seq: number;
  readonly finished: boolean;
  readonly checked: number;
  readonly total: number;
  readonly proposals: number;
  readonly pending: number;
}

/** 复核时间线（R13）：每次复核一行。 */
export function timeline(store: Store): TimelineRow[] {
  const proposals = loadProposals(store);
  const views = queue(store);
  const rows: TimelineRow[] = [];
  for (const event of store.readEvents()) {
    if (event.type !== "run_started") continue;
    const runId = String(event.payload["run_id"] ?? "");
    rows.push({
      run_id: runId,
      started_seq: event.seq,
      finished: false,
      checked: 0,
      total: 0,
      proposals: proposals.filter((proposal) => proposal.run_id === runId).length,
      pending: views.filter((view) => view.run_id === runId && view.status === "待处理").length,
    });
  }
  return rows;
}
