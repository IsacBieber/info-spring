/**
 * 评审队列、决定与回滚（规则总表 G10–G19；事件与派生值 3.5；评审页对接）。
 *
 * 队列的状态、分组、依赖、检查结论全部从事件现算。决定写成 review_decided；接受时先按当前库
 * 重新检查（G14），再把改动里的事件原样追加（via = 改动编号），与决定在同一个事务里。
 * 撤回 = 回滚（G18）：让那次接受带进来的事件作废，派生值按剩下的事件重算；之后有事件依赖它们时，
 * 程序列出“需一起撤回”的清单，确认时清单必须和重算的一致才执行。
 */
import type { NewEvent, StoredEvent } from "../../../shared/schema/events";
import { ERRORS } from "../../../shared/schema/errors";
import type { ErrorDetail } from "../../../shared/schema/requests";
import type { DiffPart } from "../../../shared/diff";
import type { Store } from "../store/store";
import { readKeys, writeKeysForEvent } from "../write/rwkeys";
import { fidelityOf, involvesUser, plannedFromEvent, recheck } from "./propose";
import {
  buildQueueContext,
  dependenciesOf,
  statusOf,
  type DecisionRow,
  type InnerEvent,
  type ProposalRow,
  type ProposalStatus,
  type QueueContext,
} from "./proposals";
import { status as runStatus } from "./run";

export type { ProposalStatus } from "./proposals";

const AT = (): string => new Date().toISOString();

function err(code: string, at: string, extras: Record<string, unknown> = {}): ErrorDetail {
  const spec = ERRORS[code as keyof typeof ERRORS];
  return { code, at, reason: spec?.reason ?? "出错了", next: spec?.next ?? null, ...extras };
}

/** 评审分组（需求 3.7、规则总表 G2），越靠前越关键。 */
export type ReviewGroup = "涉及你的决定" | "含义变动" | "位置变动" | "文字润色";

const GROUP_PRIORITY: Readonly<Record<ReviewGroup, number>> = { 涉及你的决定: 0, 含义变动: 1, 位置变动: 2, 文字润色: 3 };

export interface ProposalView {
  readonly proposal_id: string;
  readonly run_id: string;
  readonly target: string;
  readonly target_title: string;
  readonly kind: string;
  readonly group: ReviewGroup;
  readonly status: ProposalStatus;
  readonly dependencies: string[];
  readonly seq: number;
  readonly summary: string;
  readonly reason: string;
  readonly cites: ReadonlyArray<{ source_id: string; quote: string }>;
  readonly submitter: string;
  /** 文字修订：逐组差异与含义差异（“数字变了：20 → 16.7”）；其他改动为 null。 */
  readonly check: { readonly kind: "文字润色" | "含义变动"; readonly findings: string[]; readonly diff: DiffPart[][] } | null;
  readonly before: string | null;
  readonly after: string | null;
  /** 矛盾项：两条记录并排（G17）。 */
  readonly choice: { readonly a: string; readonly b: string } | null;
}

function relationTypeOf(store: Store, event: InnerEvent): string {
  if (event.type === "relation_added") return String(event.payload["type"] ?? "");
  if (event.type === "relation_withdrawn") {
    return String(store.getRow("d_p7_relations", "relation_id = ?", [String(event.payload["relation_id"] ?? "")])?.["type"] ?? "");
  }
  return "";
}

/** G2：先看是否涉及你的决定，命中即归第一组；否则按事件类型归组（需求 3.7 的去向表）。全函数。 */
function groupOf(store: Store, proposal: ProposalRow, live: boolean): ReviewGroup {
  const first = proposal.events[0];
  if (first === undefined) return "含义变动";
  if (first.type === "decision_marked" || first.type === "decision_unmarked") return "涉及你的决定";
  if (live && involvesUser(store, first, proposal.submitter, AT())) return "涉及你的决定";
  switch (first.type) {
    case "content_revised": {
      const fidelity = fidelityOf(proposal.before, proposal.after, proposal.sentenceMap);
      return fidelity?.kind ?? "含义变动";
    }
    case "record_moved":
      return "位置变动";
    case "relation_added":
    case "relation_withdrawn":
      return relationTypeOf(store, first) === "相关" ? "位置变动" : "含义变动";
    default:
      // 新建、取代、更新根的现状：含义变动（一处改动只含一个操作，所以不会是“只为归组而建的主题记录”）
      return "含义变动";
  }
}

function titleOf(store: Store, recordId: string): string {
  return String(store.getRow("d_p1_records", "record_id = ?", [recordId])?.["title"] ?? "");
}

function viewOf(ctx: QueueContext, proposal: ProposalRow): ProposalView {
  const status = statusOf(ctx, proposal);
  const live = status === "待处理" || status === "需先接受依赖";
  const first = proposal.events[0];
  const fidelity = fidelityOf(proposal.before, proposal.after, proposal.sentenceMap);
  const contradiction = first?.type === "relation_added" && first.payload["type"] === "矛盾";
  return {
    proposal_id: proposal.proposal_id,
    run_id: proposal.run_id,
    target: proposal.target,
    target_title: titleOf(ctx.store, proposal.target),
    kind: first?.type ?? "",
    group: groupOf(ctx.store, proposal, live),
    status,
    dependencies: dependenciesOf(ctx.proposals, proposal),
    seq: proposal.seq,
    summary: proposal.summary,
    reason: proposal.reason,
    cites: proposal.cites,
    submitter: proposal.submitter,
    check: fidelity === null ? null : { kind: fidelity.kind, findings: fidelity.findings.map((finding) => finding.message), diff: fidelity.groups.map((group) => group.diff) },
    before: proposal.before,
    after: proposal.after,
    choice: contradiction ? { a: String(first.payload["from"] ?? ""), b: String(first.payload["to"] ?? "") } : null,
  };
}

/** G19：被依赖的在前；没有依赖关系的，按组的重要程度、再按提出时间（带优先级的拓扑排序）。 */
function ordered(views: readonly ProposalView[]): ProposalView[] {
  const byId = new Map(views.map((view) => [view.proposal_id, view]));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const view of views) {
    const deps = view.dependencies.filter((dep) => byId.has(dep));
    indegree.set(view.proposal_id, deps.length);
    for (const dep of deps) dependents.set(dep, [...(dependents.get(dep) ?? []), view.proposal_id]);
  }
  const rank = (view: ProposalView): [number, number] => [GROUP_PRIORITY[view.group], view.seq];
  const ready = views.filter((view) => (indegree.get(view.proposal_id) ?? 0) === 0);
  const result: ProposalView[] = [];
  while (ready.length > 0) {
    ready.sort((left, right) => {
      const [lg, ls] = rank(left);
      const [rg, rs] = rank(right);
      return lg - rg || ls - rs;
    });
    const view = ready.shift();
    if (view === undefined) break;
    result.push(view);
    for (const dependent of dependents.get(view.proposal_id) ?? []) {
      const left = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, left);
      const next = byId.get(dependent);
      if (left === 0 && next !== undefined) ready.push(next);
    }
  }
  return result;
}

/** 当前评审队列（全部轮次，一个队列）。 */
export function queue(store: Store): ProposalView[] {
  const ctx = buildQueueContext(store);
  return ordered(ctx.proposals.map((proposal) => viewOf(ctx, proposal)));
}

/** 你留过的评审意见（F9：新一轮复核开始时先交给 Agent）。 */
export function comments(store: Store): Array<{ proposal_id: string; decision: string; comment: string; summary: string }> {
  const ctx = buildQueueContext(store);
  const result: Array<{ proposal_id: string; decision: string; comment: string; summary: string }> = [];
  for (const [proposalId, decision] of ctx.decisions) {
    if (decision.undone || decision.comment === null) continue;
    const proposal = ctx.proposals.find((candidate) => candidate.proposal_id === proposalId);
    result.push({ proposal_id: proposalId, decision: decision.decision, comment: decision.comment, summary: proposal?.summary ?? "" });
  }
  return result;
}

export interface DecideResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly decision_id?: string | undefined;
  readonly events?: number[] | undefined;
  /** 撤回被挡住时：需一起撤回的清单（G18）。 */
  readonly closure?: readonly ClosureItem[] | undefined;
  readonly closure_seqs?: readonly number[] | undefined;
}

export interface DecideOptions {
  readonly comment?: string;
  /** 修改后接受：你写的文字（G15）。 */
  readonly editedValue?: string;
  /** 矛盾项：保留哪一条（G17）。 */
  readonly keptRecord?: string;
  /** 矛盾项：两条都对，不矛盾（G17）。 */
  readonly notContradiction?: boolean;
}

function nonEmpty(text: string | undefined): string | undefined {
  return text === undefined || text.trim().length === 0 ? undefined : text.trim();
}

/** 修改后接受：把你的文字放进修订事件（只对文字修订开放）。 */
function editedEvents(events: readonly InnerEvent[], edited: string): InnerEvent[] | null {
  const first = events[0];
  if (first === undefined || first.type !== "content_revised") return null;
  const aspect = String(first.payload["aspect"] ?? "");
  if (!/^(title|purpose|detail|key:.+)$/u.test(aspect)) return null;
  const value = first.payload["value"];
  const nextValue = value !== null && typeof value === "object" ? { ...(value as Record<string, unknown>), text: edited } : edited;
  return [{ type: first.type, payload: { ...first.payload, value: nextValue } }];
}

/** 矛盾项保留一条（G17）：保留的取代另一条，另一条的子节点移到保留的那条下（D1）。 */
function keepEvents(store: Store, proposal: ProposalRow, kept: string): InnerEvent[] | null {
  const first = proposal.events[0];
  if (first?.type !== "relation_added" || first.payload["type"] !== "矛盾") return null;
  const from = String(first.payload["from"] ?? "");
  const to = String(first.payload["to"] ?? "");
  if (kept !== from && kept !== to) return null;
  const other = kept === from ? to : from;
  const children = (store.db.query("SELECT child_id FROM d_p4_children WHERE parent_id = ? ORDER BY added_seq").all(other) as Array<{ child_id: string }>).map((row) => row.child_id);
  return [
    { type: "record_superseded", payload: { old_id: other, new_id: kept, children: children.map((child) => ({ child_id: child, to: "new" })) } },
    ...children.map((child) => ({ type: "record_moved", payload: { record_id: child, new_parent_id: kept } })),
  ];
}

/** 写入一批经过重新检查的事件，连同读写集（与决定同一事务）。 */
function appendChecked(store: Store, events: readonly InnerEvent[], actor: string, via: string, decision: NewEvent, at: string): { ok: true; seqs: number[] } | { ok: false; errors: ErrorDetail[] } {
  const ops = events.flatMap((event) => {
    const op = plannedFromEvent(event, actor, at);
    return op === null ? [] : [op];
  });
  const checks = recheck(store, ops, "user", at);
  if (checks.errors.length > 0) return { ok: false, errors: checks.errors };
  const newEvents: NewEvent[] = events.map((event) => ({ type: event.type, actor, at, payload: event.payload, via }) as unknown as NewEvent);
  const reads = readKeys([...(checks.readset?.records.keys() ?? []), ...ops.flatMap((op) => Object.values(op).filter((value): value is string => typeof value === "string" && store.semanticVersion(value) !== null))], checks.readset?.negatives ?? []);
  const writeKeys = newEvents.map((event) => writeKeysForEvent(store, event));
  const seqs = store.appendEvents([...newEvents, decision], {
    extraWrites: () => {
      const last = store.eventCount();
      const first = last - newEvents.length;
      writeKeys.forEach((writes, index) => store.saveRwset(first + index, reads, writes));
    },
  });
  return { ok: true, seqs };
}

/** 决定：接受 / 拒绝 / 修改后接受 / 矛盾项（G12–G17）。 */
export function decide(store: Store, proposalId: string, decision: "接受" | "拒绝" | "修改后接受" | "二选一", options: DecideOptions = {}): DecideResult {
  const ctx = buildQueueContext(store);
  const proposal = ctx.proposals.find((candidate) => candidate.proposal_id === proposalId);
  if (proposal === undefined) return { ok: false, errors: [err("NOT_FOUND", proposalId)] };
  const status = statusOf(ctx, proposal);
  if (status === "需重新检查") return { ok: false, errors: [err("REVIEW_STALE", proposalId)] };
  if (status === "需先接受依赖" && decision !== "拒绝") {
    const waiting = dependenciesOf(ctx.proposals, proposal).filter((dep) => ctx.decisions.get(dep) === undefined || ctx.decisions.get(dep)?.undone === true);
    return { ok: false, errors: [err("DEP_NOT_ACCEPTED", proposalId, { dependencies: waiting })] };
  }
  if (status !== "待处理" && status !== "需先接受依赖") return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: `这处改动现在是“${status}”，不能再决定` })] };
  const at = AT();
  const comment = nonEmpty(options.comment);

  if (decision === "拒绝" || (decision === "二选一" && options.notContradiction === true)) {
    // 拒绝；“两条都对，不矛盾”也记为拒绝这条矛盾关系：依赖它的改动随之失效（G13），同样的改法以后不再提（G7）
    const reason = decision === "拒绝" ? comment : (comment ?? "两条都对，不矛盾");
    const seqs = store.appendEvents([
      { type: "review_decided", actor: "user", at, payload: { proposal_id: proposalId, decision: "拒绝", ...(reason === undefined ? {} : { comment: reason }) } },
    ]);
    return { ok: true, errors: [], decision_id: store.readEventsOfType("review_decided").at(-1)?.id, events: seqs };
  }

  let events: InnerEvent[] | null = [...proposal.events];
  let actor = proposal.submitter;
  if (decision === "修改后接受") {
    if (options.editedValue === undefined) return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "修改后接受要带你的文字" })] };
    events = editedEvents(proposal.events, options.editedValue);
    actor = "user"; // G15：作者记为你，此后受 D3 保护
    if (events === null) return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "只有文字修订可以修改后接受" })] };
  }
  if (decision === "二选一") {
    if (options.keptRecord === undefined) return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "要说明保留哪一条，或选“不矛盾”" })] };
    events = keepEvents(store, proposal, options.keptRecord);
    actor = "user";
    if (events === null) return { ok: false, errors: [err("FORMAT_INVALID", proposalId, { detail: "这处改动不是矛盾项，或保留的不是两条之一" })] };
  }
  const decided: NewEvent = {
    type: "review_decided",
    actor: "user",
    at,
    payload: {
      proposal_id: proposalId,
      decision,
      ...(comment === undefined ? {} : { comment }),
      ...(options.editedValue === undefined ? {} : { edited_value: options.editedValue }),
      ...(options.keptRecord === undefined ? {} : { kept_record: options.keptRecord }),
    },
  };
  const written = appendChecked(store, events, actor, proposalId, decided, at);
  if (!written.ok) return { ok: false, errors: written.errors };
  return { ok: true, errors: [], decision_id: store.readEventsOfType("review_decided").at(-1)?.id, events: written.seqs };
}

/**
 * 整组接受（G16）：只对“位置变动”组开放；组内全部待处理、全部检查通过、没有组外依赖未接受。
 * 任何一条不过，整组不动（一个事务，失败即回滚）。
 */
export function acceptGroup(store: Store, group: string): DecideResult {
  if (group !== "位置变动") return { ok: false, errors: [err("GROUP_NOT_CLEAN", group, { detail: "整组接受只对位置变动组开放" })] };
  const views = queue(store).filter((view) => view.group === "位置变动" && (view.status === "待处理" || view.status === "需先接受依赖"));
  if (views.length === 0) return { ok: false, errors: [err("GROUP_NOT_CLEAN", group, { detail: "这一组没有待处理的改动" })] };
  const inGroup = new Set(views.map((view) => view.proposal_id));
  const ctx = buildQueueContext(store);
  for (const view of views) {
    for (const dep of view.dependencies) {
      const decision = ctx.decisions.get(dep);
      const accepted = decision !== undefined && !decision.undone && decision.decision !== "拒绝";
      if (!accepted && !inGroup.has(dep)) return { ok: false, errors: [err("GROUP_NOT_CLEAN", view.proposal_id, { detail: "有组外的依赖还没接受", dependency: dep })] };
    }
  }
  const seqs: number[] = [];
  let failure: ErrorDetail[] | null = null;
  const run = store.db.transaction(() => {
    for (const view of views) {
      const result = decide(store, view.proposal_id, "接受");
      if (!result.ok) {
        failure = [err("GROUP_NOT_CLEAN", view.proposal_id, { detail: "这一条没通过检查", errors: result.errors })];
        throw new Error("GROUP_NOT_CLEAN");
      }
      seqs.push(...(result.events ?? []));
    }
  });
  try {
    run();
  } catch (caught) {
    if (failure !== null) return { ok: false, errors: failure };
    throw caught;
  }
  return { ok: true, errors: [], events: seqs };
}

export interface ClosureItem {
  readonly kind: "接受的改动" | "Agent 的写入" | "复核判断" | "其他";
  readonly seqs: readonly number[];
  /** 一句人话：例如“你接受的‘补充适用条件’”。 */
  readonly text: string;
}

interface Rwset {
  readonly reads: readonly string[];
  readonly writes: readonly string[];
}

const RECORD_EVENT_TYPES = new Set([
  "source_captured", "record_created", "content_revised", "record_moved", "record_superseded",
  "relation_added", "relation_withdrawn", "decision_marked", "decision_unmarked", "root_state_updated", "judgment_recorded",
]);

/** 没存读写集的记录事件（例如直接写入的）：保守地当作读写了 payload 里出现的全部编号。 */
function fallbackRwset(event: StoredEvent): Rwset {
  const ids: string[] = [];
  for (const value of Object.values(event.payload)) if (typeof value === "string") ids.push(value);
  return { reads: ids, writes: ids };
}

/**
 * 需一起撤回的事件（G18、待解算法问题 P2）：从 U 的写集出发，沿“读集或写集相交”往后求可达闭包。
 * 依赖只指向更晚的事件，所以按序号一遍扫完即是闭包。闭包里的事件若来自别的被接受的改动，
 * 那次接受整体一起撤回（它的全部事件都作废）。
 */
function closureOf(store: Store, undoSeqs: ReadonlySet<number>): number[] {
  const voided = store.voidedSeqs();
  const rows = new Map(
    (store.db.query("SELECT seq, reads, writes FROM rwsets").all() as Array<{ seq: number; reads: string; writes: string }>).map((row) => [
      row.seq,
      { reads: JSON.parse(row.reads) as string[], writes: JSON.parse(row.writes) as string[] },
    ]),
  );
  const firstSeq = Math.min(...undoSeqs);
  const events = store.readEvents(firstSeq - 1).filter((event) => !voided.has(event.seq));
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  const rwOf = (event: StoredEvent): Rwset => rows.get(event.seq) ?? (RECORD_EVENT_TYPES.has(event.type) ? fallbackRwset(event) : { reads: [], writes: [] });
  const written = new Set<string>();
  for (const event of events) if (undoSeqs.has(event.seq)) for (const key of rwOf(event).writes) written.add(key);
  const byVia = new Map<string, number[]>();
  for (const event of events) if (event.via !== null) byVia.set(event.via, [...(byVia.get(event.via) ?? []), event.seq]);
  const closure = new Set<number>();
  for (const event of events) {
    if (undoSeqs.has(event.seq) || closure.has(event.seq) || !RECORD_EVENT_TYPES.has(event.type)) continue;
    const rwset = rwOf(event);
    if (!rwset.reads.some((key) => written.has(key)) && !rwset.writes.some((key) => written.has(key))) continue;
    const group = event.via !== null ? (byVia.get(event.via) ?? [event.seq]) : [event.seq];
    for (const seq of group) {
      if (undoSeqs.has(seq) || closure.has(seq)) continue;
      closure.add(seq);
      const member = bySeq.get(seq);
      if (member !== undefined) for (const key of rwOf(member).writes) written.add(key);
    }
  }
  return [...closure].sort((left, right) => left - right);
}

function describeClosure(store: Store, ctx: QueueContext, seqs: readonly number[]): ClosureItem[] {
  const events = new Map(store.readEvents(Math.min(...seqs) - 1).map((event) => [event.seq, event]));
  const items: ClosureItem[] = [];
  const byVia = new Map<string, number[]>();
  const byCall = new Map<string, number[]>();
  for (const seq of seqs) {
    const event = events.get(seq);
    if (event === undefined) continue;
    if (event.via !== null) byVia.set(event.via, [...(byVia.get(event.via) ?? []), seq]);
    else if (event.type === "judgment_recorded") items.push({ kind: "复核判断", seqs: [seq], text: `对《${titleOf(store, String(event.payload["record_id"] ?? ""))}》的复核判断` });
    else if (event.call_id !== null) byCall.set(event.call_id, [...(byCall.get(event.call_id) ?? []), seq]);
    else items.push({ kind: "其他", seqs: [seq], text: `${event.type}（第 ${seq} 条）` });
  }
  for (const [via, list] of byVia) {
    const proposal = ctx.proposals.find((candidate) => candidate.proposal_id === via);
    items.push({ kind: "接受的改动", seqs: list, text: `你接受的“${proposal?.summary ?? via}”` });
  }
  for (const [callId, list] of byCall) {
    const first = events.get(list[0] ?? -1);
    items.push({ kind: "Agent 的写入", seqs: list, text: `${first?.actor ?? "Agent"} 在 ${first?.at ?? ""} 的写入（${list.length} 条，调用 ${callId}）` });
  }
  return items;
}

/** 撤回（G18）：撤回接受 = 回滚；撤回拒绝 = 依赖它而失效的改动恢复、意见作废。 */
export function undo(store: Store, decisionId: string, confirm?: readonly number[]): DecideResult {
  const ctx = buildQueueContext(store);
  const decision = [...ctx.decisions.values()].find((row) => row.decisionId === decisionId) ?? null;
  if (decision === null) return { ok: false, errors: [err("NOT_FOUND", decisionId)] };
  if (decision.undone) return { ok: false, errors: [err("FORMAT_INVALID", decisionId, { detail: "这个决定已经撤回过" })] };
  const at = AT();
  const voided = store.voidedSeqs();
  const accepted = store.readEvents().filter((event) => event.via === decision.proposalId && !voided.has(event.seq)).map((event) => event.seq);
  if (decision.decision === "拒绝" || accepted.length === 0) {
    store.appendEvents([{ type: "review_undone", actor: "user", at, payload: { decision_id: decisionId } }]);
    return { ok: true, errors: [], decision_id: decisionId };
  }
  const undoSeqs = new Set(accepted);
  const closure = closureOf(store, undoSeqs);
  if (closure.length > 0) {
    const provided = [...(confirm ?? [])].sort((left, right) => left - right);
    const same = provided.length === closure.length && provided.every((seq, index) => seq === closure[index]);
    if (!same) {
      return { ok: false, errors: [err("UNDO_BLOCKED", decisionId, { events: closure })], closure: describeClosure(store, ctx, closure), closure_seqs: closure };
    }
  }
  // 闭包里来自别的被接受改动的事件：那几次决定一起撤回
  const allSeqs = new Set([...undoSeqs, ...closure]);
  const dependentDecisions: DecisionRow[] = [];
  const events = new Map(store.readEvents(Math.min(...allSeqs) - 1).map((event) => [event.seq, event]));
  for (const seq of closure) {
    const via = events.get(seq)?.via;
    if (via === null || via === undefined) continue;
    const other = ctx.decisions.get(via);
    if (other !== undefined && !other.undone && !dependentDecisions.some((row) => row.decisionId === other.decisionId)) dependentDecisions.push(other);
  }
  const run = store.db.transaction(() => {
    const undoEvents: NewEvent[] = [decision, ...dependentDecisions].map((row) => ({ type: "review_undone", actor: "user", at, payload: { decision_id: row.decisionId } }));
    const seqs = store.appendEvents(undoEvents);
    const by = seqs[0] ?? store.eventCount();
    for (const seq of allSeqs) if (!voided.has(seq)) store.db.query("INSERT INTO voided (seq, voided_by) VALUES (?, ?)").run(seq, by);
    store.rebuildDerived(store.voidedSeqs());
  });
  run();
  return { ok: true, errors: [], decision_id: decisionId };
}

export interface TimelineRow {
  readonly run_id: string;
  readonly started_at: string;
  readonly started_seq: number;
  readonly finished: boolean;
  readonly checked: number;
  readonly total: number;
  readonly last_activity: string;
  readonly proposals: number;
  readonly pending: number;
}

/** 复核时间线（R13）：每次复核一行，新的在上。 */
export function timeline(store: Store): TimelineRow[] {
  const views = queue(store);
  const activity = new Map<string, string>();
  for (const event of store.readEventsOfType(["judgment_recorded", "proposal_submitted", "run_started"])) {
    const runId = String(event.payload["run_id"] ?? "");
    if (runId !== "") activity.set(runId, event.at);
  }
  const rows: TimelineRow[] = [];
  for (const event of store.readEventsOfType("run_started")) {
    const runId = String(event.payload["run_id"] ?? "");
    const current = runStatus(store, runId);
    const runViews = views.filter((view) => view.run_id === runId);
    rows.push({
      run_id: runId,
      started_at: event.at,
      started_seq: event.seq,
      finished: current.finished,
      checked: current.checked,
      total: current.total,
      last_activity: activity.get(runId) ?? event.at,
      proposals: runViews.length,
      pending: runViews.filter((view) => view.status === "待处理" || view.status === "需先接受依赖").length,
    });
  }
  return rows.reverse();
}
