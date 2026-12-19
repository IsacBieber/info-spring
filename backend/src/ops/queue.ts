/**
 * 评审队列、决定与回滚（规则总表 G10–G19；事件与派生值 3.5；评审页对接）。只有你在网页上做决定。
 *
 * 接受：先按当前库重新检查（G14），再把改动里的事件原样追加（via = 改动编号），与决定同一个事务。
 * 撤回 = 回滚（G18）：让那次接受带进来的事件作废，内存从作废点前的快照重算；之后有事件依赖它们时，
 * 列出“需一起撤回”的清单，确认时清单必须和重算的一致才执行。
 */
import type { NewEvent, ReviewGoal, StoredEvent } from "../../../shared/schema/events";
import type { ErrorDetail } from "../../../shared/schema/requests";
import type { DiffPart } from "../../../shared/diff";
import { errorDetail } from "../rules/registry";
import { actorName, type OpContext } from "./context";
import { fidelityOf, involvesUser, plannedFromEvent, recheck } from "./propose";
import { dependenciesOf, isOpen, loadQueue, statusOf, type InnerEvent, type Proposal, type ProposalStatus, type Queue } from "./proposals";
import { isPureDetailFormatting, isLosslessRewrite, isSafeLosslessRewrite } from "./lossless";
import { runSummaries } from "./review";
import { writeKeys } from "./rwkeys";

export type { ProposalStatus } from "./proposals";

/** 评审分组（需求 3.7、G2），越靠前越关键。 */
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
  /** 提出它的复核目标。 */
  readonly goal: ReviewGoal;
  /** 文字修订：逐组差异与含义差异（“数字变了：20 → 16.7”）。 */
  readonly check: { readonly kind: "文字润色" | "含义变动"; readonly findings: string[]; readonly diff: DiffPart[][] } | null;
  /** 信息无损的简介改写：被删的字在正文里还查得到。 */
  readonly lossless: boolean;
  /** 这条记录上只有这一处待处理改动：可以走快速通道整批接受，不会让别的改动变成“需重新检查”。 */
  readonly losslessBatch: boolean;
  /** 由低风险分层自动生效，可在收件箱或网页随时撤回。 */
  readonly autoApplied: boolean;
  readonly before: string | null;
  readonly after: string | null;
  /** 矛盾项：两条记录并排（G17）。 */
  readonly choice: { readonly a: string; readonly b: string } | null;
}

/** G2：先看是否涉及你的决定，命中即归第一组；否则按事件类型归组（需求 3.7 的去向表）。 */
function groupOf(ctx: OpContext, proposal: Proposal, open: boolean, fidelity: ReturnType<typeof fidelityOf>): ReviewGroup {
  const first = proposal.events[0];
  if (first === undefined) return "含义变动";
  if (first.type === "decision_marked" || first.type === "decision_unmarked") return "涉及你的决定";
  if (open && involvesUser(ctx.library, first, proposal.submitter, ctx.at)) return "涉及你的决定";
  switch (first.type) {
    case "content_revised":
      return fidelity?.kind ?? "含义变动";
    case "record_moved":
      return "位置变动";
    case "relation_added":
      return first.payload["type"] === "相关" ? "位置变动" : "含义变动";
    case "relation_withdrawn":
      return ctx.library.state.relations.get(String(first.payload["relation_id"] ?? ""))?.type === "相关" ? "位置变动" : "含义变动";
    default:
      return "含义变动"; // 新建、取代、更新根的现状
  }
}

/** 待定的位置改动从事件取真正的目标，避免只凭提交者的一句话判断。 */
function positionPreview(ctx: OpContext, first: InnerEvent | undefined): { before: string | null; after: string | null } | null {
  if (!first) return null;
  const state = ctx.library.state;
  const title = (id: unknown) => typeof id === "string" ? (state.records.get(id)?.title ?? id) + " (" + id + ")" : "无上级记录";
  const data = first.payload;
  if (first.type === "record_moved") {
    const record = state.records.get(String(data["record_id"]));
    if (!record) return null;
    return { before: title(record.parent), after: title(data["new_parent_id"]) };
  }
  if (first.type === "relation_added" && data["type"] === "相关") {
    return { before: null, after: title(data["from"]) + " ↔ " + title(data["to"]) };
  }
  if (first.type === "relation_withdrawn") {
    const relation = state.relations.get(String(data["relation_id"]));
    if (relation?.type === "相关") return { before: title(relation.from) + " ↔ " + title(relation.to), after: null };
  }
  return null;
}

function viewOf(ctx: OpContext, queue: Queue, proposal: Proposal): ProposalView {
  const status = statusOf(queue, proposal);
  const first = proposal.events[0];
  const fidelity = fidelityOf(proposal.before, proposal.after, proposal.sentenceMap);
  const position = isOpen(status) ? positionPreview(ctx, first) : null;
  return {
    proposal_id: proposal.id,
    run_id: proposal.runId,
    target: proposal.target,
    target_title: ctx.library.state.records.get(proposal.target)?.title ?? "",
    kind: first?.type ?? "",
    group: groupOf(ctx, proposal, isOpen(status), fidelity),
    status,
    dependencies: dependenciesOf(queue, proposal),
    seq: proposal.seq,
    summary: proposal.summary,
    reason: proposal.reason,
    cites: proposal.cites,
    submitter: proposal.submitter,
    goal: proposal.goal,
    check: fidelity === null ? null : { kind: fidelity.kind, findings: fidelity.findings.map((finding) => finding.message), diff: fidelity.groups.map((group) => group.diff) },
    lossless: isLosslessRewrite(ctx.library.state, proposal),
    losslessBatch: false,
    autoApplied: queue.decisions.get(proposal.id)?.auto === true,
    before: position ? position.before : proposal.before,
    after: position ? position.after : proposal.after,
    choice: first?.type === "relation_added" && first.payload["type"] === "矛盾" ? { a: String(first.payload["from"] ?? ""), b: String(first.payload["to"] ?? "") } : null,
  };
}

/** G19：被依赖的在前；没有依赖关系的，按组的重要程度、再按提出时间（带优先级的拓扑排序）。 */
function ordered(views: readonly ProposalView[]): ProposalView[] {
  const byId = new Map(views.map((view) => [view.proposal_id, view]));
  const indegree = new Map(views.map((view) => [view.proposal_id, view.dependencies.filter((dep) => byId.has(dep)).length]));
  const dependents = new Map<string, string[]>();
  for (const view of views) for (const dep of view.dependencies) {
    if (!byId.has(dep)) continue;
    const list = dependents.get(dep) ?? [];
    list.push(view.proposal_id);
    dependents.set(dep, list);
  }
  const ready = views.filter((view) => indegree.get(view.proposal_id) === 0);
  // 倒序存放，最优先的从末尾取；只有新依赖就绪时才重排。
  const sortReady = (): void => { ready.sort((left, right) => GROUP_PRIORITY[right.group] - GROUP_PRIORITY[left.group] || right.seq - left.seq); };
  sortReady();
  const result: ProposalView[] = [];
  while (ready.length > 0) {
    const view = ready.pop();
    if (view === undefined) break;
    result.push(view);
    let added = false;
    for (const dependent of dependents.get(view.proposal_id) ?? []) {
      const left = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, left);
      const next = byId.get(dependent);
      if (left === 0 && next !== undefined) { ready.push(next); added = true; }
    }
    if (added) sortReady();
  }
  return result;
}

/** 当前评审队列（全部轮次，一个队列）。 */
export function queue(ctx: OpContext, loaded = loadQueue(ctx.library.state)): ProposalView[] {
  const views = ordered(loaded.proposals.map((proposal) => viewOf(ctx, loaded, proposal)));
  const openByTarget = new Map<string, number>();
  for (const view of views) if (isOpen(view.status)) openByTarget.set(view.target, (openByTarget.get(view.target) ?? 0) + 1);
  return views.map((view) => ({
    ...view,
    losslessBatch: view.lossless && view.status === "待处理" && (openByTarget.get(view.target) ?? 0) === 1,
  }));
}

/** 这处改动当前有效的决定（撤回过的不算）：网页显示“已接受 / 已拒绝 / 自动生效”和撤回按钮要用。 */
export function decisionOf(loaded: Queue, proposalId: string): { decision_id: string; decision: string; comment: string | null; auto: boolean } | null {
  const decision = loaded.decisions.get(proposalId);
  return decision === undefined ? null : { decision_id: decision.id, decision: decision.decision, comment: decision.comment, auto: decision.auto };
}

/** 你留过的评审意见（F9：新一轮复核开始时先交给 Agent）。 */
export function comments(ctx: OpContext): Array<{ proposal_id: string; decision: string; comment: string; summary: string }> {
  const loaded = loadQueue(ctx.library.state);
  return [...loaded.decisions.values()].flatMap((decision) =>
    decision.comment === null ? [] : [{ proposal_id: decision.proposalId, decision: decision.decision, comment: decision.comment, summary: loaded.byId.get(decision.proposalId)?.summary ?? "" }],
  );
}

export interface ClosureItem {
  readonly kind: "接受的改动" | "Agent 的写入" | "复核判断" | "其他";
  readonly seqs: readonly number[];
  readonly text: string;
}

export interface DecideResult {
  readonly ok: boolean;
  readonly errors: readonly ErrorDetail[];
  readonly decision_id?: string;
  readonly events?: number[];
  /** 撤回被挡住时：需一起撤回的清单（G18）。 */
  readonly closure?: readonly ClosureItem[];
  readonly closure_seqs?: readonly number[];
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

function trimmed(text: string | undefined): string | undefined {
  return text === undefined || text.trim().length === 0 ? undefined : text.trim();
}

/** 修改后接受：把你的文字放进修订事件（只对文字修订开放）。 */
function editedEvents(events: readonly InnerEvent[], edited: string): InnerEvent[] | null {
  const first = events[0];
  if (first?.type !== "content_revised" || !/^(title|purpose|detail|key:.+)$/u.test(String(first.payload["aspect"] ?? ""))) return null;
  const value = first.payload["value"];
  return [{ type: first.type, payload: { ...first.payload, value: value !== null && typeof value === "object" ? { ...(value as Record<string, unknown>), text: edited } : edited } }];
}

/** 矛盾项保留一条（G17）：保留的取代另一条，另一条的子节点移到保留的那条下（D1）。 */
function keepEvents(ctx: OpContext, proposal: Proposal, kept: string): InnerEvent[] | null {
  const first = proposal.events[0];
  if (first?.type !== "relation_added" || first.payload["type"] !== "矛盾") return null;
  const from = String(first.payload["from"] ?? "");
  const to = String(first.payload["to"] ?? "");
  if (kept !== from && kept !== to) return null;
  const other = kept === from ? to : from;
  const children = [...ctx.library.state.children.get(other)].sort();
  return [
    { type: "record_superseded", payload: { old_id: other, new_id: kept, children: children.map((child) => ({ child_id: child, to: "new" })) } },
    ...children.map((child) => ({ type: "record_moved", payload: { record_id: child, new_parent_id: kept } })),
  ];
}

/** 写入一批重新检查过的事件，连同读写集和决定（同一个事务）。 */
function appendChecked(ctx: OpContext, events: readonly InnerEvent[], actor: string, via: string, decision: NewEvent): { ok: true; seqs: number[] } | { ok: false; errors: ErrorDetail[] } {
  const ops = events.flatMap((event) => plannedFromEvent(event, actor, ctx.at) ?? []);
  const checks = recheck(ctx.library, ops, "user", ctx.at);
  if (checks.errors.length > 0) return { ok: false, errors: checks.errors };
  const newEvents = events.map((event) => ({ type: event.type, actor, at: ctx.at, payload: event.payload, via }) as unknown as NewEvent);
  const writes = newEvents.map((event) => writeKeys(ctx.library.state, event));
  const stored = ctx.library.write([...newEvents, decision], {
    extra: (written) => newEvents.forEach((_, index) => {
      const seq = written[index]?.seq;
      if (seq !== undefined) ctx.library.ledger.saveRwset(seq, checks.readKeys, writes[index] ?? []);
    }),
  });
  return { ok: true, seqs: stored.map((event) => event.seq) };
}

/** 刚写下的那个决定的编号。 */
function lastDecisionId(ctx: OpContext): string {
  return ctx.library.state.review.decisions.at(-1)?.id ?? "";
}

/** 决定：接受 / 拒绝 / 修改后接受 / 矛盾项（G12–G17）。 */
export function decide(ctx: OpContext, proposalId: string, decision: "接受" | "拒绝" | "修改后接受" | "二选一", options: DecideOptions = {}): DecideResult {
  return decideLoaded(ctx, loadQueue(ctx.library.state), proposalId, decision, options);
}

// 组内共享不变的建议与依赖。每条仍按当前决定、watch 和最新记录重新判定、执行规则。
function decideLoaded(ctx: OpContext, loaded: Queue, proposalId: string, decision: "接受" | "拒绝" | "修改后接受" | "二选一", options: DecideOptions): DecideResult {
  const proposal = loaded.byId.get(proposalId);
  if (proposal === undefined) return { ok: false, errors: [errorDetail("NOT_FOUND", proposalId)] };
  const current = statusOf(loaded, proposal);
  if (current === "需重新检查") return { ok: false, errors: [errorDetail("REVIEW_STALE", proposalId)] };
  if (current === "需先接受依赖" && decision !== "拒绝") {
    return { ok: false, errors: [errorDetail("DEP_NOT_ACCEPTED", proposalId, { dependencies: dependenciesOf(loaded, proposal).filter((dep) => !loaded.decisions.has(dep)) })] };
  }
  if (!isOpen(current)) return { ok: false, errors: [errorDetail("FORMAT_INVALID", proposalId, { detail: `这处改动现在是“${current}”，不能再决定` })] };
  const comment = trimmed(options.comment);

  if (decision === "拒绝" || (decision === "二选一" && options.notContradiction === true)) {
    // “两条都对，不矛盾”记为拒绝这条矛盾关系：依赖它的改动随之失效（G13），同样的改法以后不再提（G7）
    const reason = decision === "拒绝" ? comment : (comment ?? "两条都对，不矛盾");
    const stored = ctx.library.write([{ type: "review_decided", actor: "user", at: ctx.at, payload: { proposal_id: proposalId, decision: "拒绝", ...(reason === undefined ? {} : { comment: reason }) } }]);
    return { ok: true, errors: [], decision_id: lastDecisionId(ctx), events: stored.map((event) => event.seq) };
  }

  let events: InnerEvent[] | null = [...proposal.events];
  let actor = proposal.submitter;
  if (decision === "修改后接受") {
    if (options.editedValue === undefined) return { ok: false, errors: [errorDetail("FORMAT_INVALID", proposalId, { detail: "修改后接受要带你的文字" })] };
    events = editedEvents(proposal.events, options.editedValue);
    actor = "user"; // G15：作者记为你，此后受 D3 保护
    if (events === null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", proposalId, { detail: "只有文字修订可以修改后接受" })] };
  }
  if (decision === "二选一") {
    if (options.keptRecord === undefined) return { ok: false, errors: [errorDetail("FORMAT_INVALID", proposalId, { detail: "要说明保留哪一条，或选“不矛盾”" })] };
    events = keepEvents(ctx, proposal, options.keptRecord);
    actor = "user";
    if (events === null) return { ok: false, errors: [errorDetail("FORMAT_INVALID", proposalId, { detail: "这处改动不是矛盾项，或保留的不是两条之一" })] };
  }
  const decided: NewEvent = {
    type: "review_decided",
    actor: "user",
    at: ctx.at,
    payload: {
      proposal_id: proposalId,
      decision,
      ...(comment === undefined ? {} : { comment }),
      ...(options.editedValue === undefined ? {} : { edited_value: options.editedValue }),
      ...(options.keptRecord === undefined ? {} : { kept_record: options.keptRecord }),
    },
  };
  const written = appendChecked(ctx, events, actor, proposalId, decided);
  if (!written.ok) return { ok: false, errors: written.errors };
  return { ok: true, errors: [], decision_id: lastDecisionId(ctx), events: written.seqs };
}

/** 整组接受（G16）：只对位置变动组；组内全部检查通过、没有组外依赖未接受；任何一条不过，整组不动。 */
export function acceptGroup(ctx: OpContext, group: string, expected?: unknown): DecideResult {
  if (group !== "位置变动") return { ok: false, errors: [errorDetail("GROUP_NOT_CLEAN", group, { detail: "整组接受只对位置变动组开放" })] };
  const loaded = loadQueue(ctx.library.state);
  const views = queue(ctx, loaded).filter((view) => view.group === "位置变动" && isOpen(view.status));
  if (views.length === 0) return { ok: false, errors: [errorDetail("GROUP_NOT_CLEAN", group, { detail: "这一组没有待处理的改动" })] };
  return acceptViews(ctx, loaded, views, expected);
}

/**
 * 快速通道（G16 补充）：一批“信息无损”的简介改写（被删的字在正文里还查得到）一次接受。
 * 只接受这批，组里其余改动原样留着逐条看。
 */
export function acceptLossless(ctx: OpContext, group: string, expected?: unknown): DecideResult {
  const loaded = loadQueue(ctx.library.state);
  const candidates = queue(ctx, loaded).filter((view) => view.group === group && view.losslessBatch);
  const ids = new Set(candidates.map((view) => view.proposal_id));
  const decisions = loaded.decisions;
  // 依赖没接受（也不在本批里）的先留给你，不拖累整批
  const views = candidates.filter((view) =>
    view.dependencies.every((dep) => ids.has(dep) || decisions.get(dep)?.decision !== "拒绝" && decisions.has(dep)),
  );
  if (views.length === 0) return { ok: false, errors: [errorDetail("GROUP_NOT_CLEAN", group, { detail: "这一组没有可整批接受的信息无损改写" })] };
  return acceptViews(ctx, loaded, views, expected);
}

/** 一批一起接受：任何一条不过，整批不动。 */
function acceptViews(ctx: OpContext, loaded: Queue, views: readonly ProposalView[], expected?: unknown): DecideResult {
  // 新网页确认的是预览中的确切列表。旧客户端未附清单时保留已有整组操作。
  if (expected !== undefined && (!Array.isArray(expected) || expected.length !== views.length ||
    views.some((view, index) => view.proposal_id !== expected[index]))) {
    return { ok: false, errors: [errorDetail("GROUP_NOT_CLEAN", "proposal_ids", { detail: "队列已变化，请重新预览这一批改动" })] };
  }
  const inGroup = new Set(views.map((view) => view.proposal_id));
  const decisions = loaded.decisions;
  for (const view of views) {
    for (const dep of view.dependencies) {
      const accepted = decisions.has(dep) && decisions.get(dep)?.decision !== "拒绝";
      if (!accepted && !inGroup.has(dep)) return { ok: false, errors: [errorDetail("GROUP_NOT_CLEAN", view.proposal_id, { detail: "有组外的依赖还没接受", dependency: dep })] };
    }
  }
  let failure: ErrorDetail[] | null = null;
  const seqs: number[] = [];
  try {
    ctx.library.atomically(() => {
      for (const view of views) {
        const result = decideLoaded(ctx, loaded, view.proposal_id, "接受", {});
        if (!result.ok) {
          failure = [errorDetail("GROUP_NOT_CLEAN", view.proposal_id, { detail: "这一条没通过检查", errors: result.errors })];
          throw new Error("GROUP_NOT_CLEAN");
        }
        loaded.syncNewDecisions();
        seqs.push(...(result.events ?? []));
      }
    });
  } catch (caught) {
    if (failure !== null) return { ok: false, errors: failure };
    throw caught;
  }
  return { ok: true, errors: [], events: seqs };
}

function isPositionLowRisk(ctx: OpContext, proposal: Proposal): boolean {
  if (proposal.events.length !== 1) return false;
  const first = proposal.events[0];
  if (first === undefined) return false;
  if (first.type === "record_moved") return true;
  if (first.type === "relation_added") return first.payload["type"] === "相关";
  if (first.type === "relation_withdrawn") {
    return ctx.library.state.relations.get(String(first.payload["relation_id"] ?? ""))?.type === "相关";
  }
  return false;
}

/**
 * 风险分层自动生效：对“好找”“好读成体系”里不涉及用户决定/含义变动的低风险整理直接落库，
 * 并记为 auto=true（不写 comment，不污染用户意见），随时可按 G18 撤回。
 */
export function autoApplyProposals(ctx: OpContext, proposalIds: readonly string[]): string[] {
  const applied: string[] = [];
  const loaded = loadQueue(ctx.library.state);
  const byTarget = new Map<string, Proposal[]>();
  for (const proposal of loaded.proposals) {
    const items = byTarget.get(proposal.target) ?? [];
    items.push(proposal);
    byTarget.set(proposal.target, items);
  }
  for (const proposalId of proposalIds) {
    const proposal = loaded.byId.get(proposalId);
    if (proposal === undefined || proposal.goal === "可信") continue;
    if (statusOf(loaded, proposal) !== "待处理") continue;
    if (byTarget.get(proposal.target)?.some(item => item !== proposal && isOpen(statusOf(loaded, item)))) continue;
    const first = proposal.events[0];
    if (first === undefined || first.type === "decision_marked" || first.type === "decision_unmarked") continue;
    if (ctx.library.state.records.get(proposal.target)?.marked === true) continue;
    if (involvesUser(ctx.library, first, proposal.submitter, ctx.at)) continue;

    const safe =
      isPositionLowRisk(ctx, proposal) ||
      isSafeLosslessRewrite(ctx.library.state, proposal) ||
      isPureDetailFormatting(proposal, fidelityOf(proposal.before, proposal.after, proposal.sentenceMap));
    if (!safe) continue;

    const decided: NewEvent = {
      type: "review_decided",
      actor: "auto",
      at: ctx.at,
      payload: { proposal_id: proposal.id, decision: "接受", auto: true },
    };
    const written = appendChecked(ctx, proposal.events, proposal.submitter, proposal.id, decided);
    if (written.ok) {
      loaded.syncNewDecisions();
      applied.push(proposal.id);
    }
  }
  return applied;
}

const RECORD_EVENTS = new Set([
  "source_captured", "record_created", "content_revised", "record_moved", "record_superseded",
  "relation_added", "relation_withdrawn", "decision_marked", "decision_unmarked", "root_state_updated", "judgment_recorded",
]);

/** 没存读写集的记录事件（例如直接写入的）：保守地当作读写了它写明的全部编号。 */
function fallbackKeys(event: StoredEvent): string[] {
  return Object.values(event.payload).filter((value): value is string => typeof value === "string");
}

/**
 * 需一起撤回的事件（G18、待解算法问题 P2）：从 U 的写集出发，沿“读集或写集相交”往后求可达闭包。
 * 依赖只指向更晚的事件，按序号扫一遍即是闭包；闭包里来自别的被接受改动的事件，那次接受整体一起撤回。
 */
function closureOf(ctx: OpContext, undoSeqs: ReadonlySet<number>): { seqs: number[]; events: Map<number, StoredEvent> } {
  const first = Math.min(...undoSeqs);
  const voided = ctx.library.ledger.voided();
  const rwsets = ctx.library.ledger.rwsets(first - 1);
  const events = ctx.library.ledger.readEvents(first - 1).filter((event) => !voided.has(event.seq));
  const bySeq = new Map(events.map((event) => [event.seq, event]));
  const keysOf = (event: StoredEvent): { reads: string[]; writes: string[] } => rwsets.get(event.seq) ?? (RECORD_EVENTS.has(event.type) ? { reads: fallbackKeys(event), writes: fallbackKeys(event) } : { reads: [], writes: [] });
  const written = new Set<string>();
  for (const event of events) if (undoSeqs.has(event.seq)) for (const key of keysOf(event).writes) written.add(key);
  const byVia = new Map<string, number[]>();
  for (const event of events) if (event.via !== null) byVia.set(event.via, [...(byVia.get(event.via) ?? []), event.seq]);
  const closure = new Set<number>();
  for (const event of events) {
    if (undoSeqs.has(event.seq) || closure.has(event.seq) || !RECORD_EVENTS.has(event.type)) continue;
    const keys = keysOf(event);
    if (!keys.reads.some((key) => written.has(key)) && !keys.writes.some((key) => written.has(key))) continue;
    for (const seq of event.via === null ? [event.seq] : (byVia.get(event.via) ?? [event.seq])) {
      if (undoSeqs.has(seq) || closure.has(seq)) continue;
      closure.add(seq);
      const member = bySeq.get(seq);
      if (member !== undefined) for (const key of keysOf(member).writes) written.add(key);
    }
  }
  return { seqs: [...closure].sort((left, right) => left - right), events: bySeq };
}

function describeClosure(ctx: OpContext, seqs: readonly number[], events: ReadonlyMap<number, StoredEvent>): ClosureItem[] {
  const loaded = loadQueue(ctx.library.state);
  const items: ClosureItem[] = [];
  const byVia = new Map<string, number[]>();
  const byCall = new Map<string, number[]>();
  for (const seq of seqs) {
    const event = events.get(seq);
    if (event === undefined) continue;
    if (event.via !== null) byVia.set(event.via, [...(byVia.get(event.via) ?? []), seq]);
    else if (event.type === "judgment_recorded") items.push({ kind: "复核判断", seqs: [seq], text: `对《${ctx.library.state.records.get(String(event.payload["record_id"] ?? ""))?.title ?? ""}》的复核判断` });
    else if (event.call_id !== null) byCall.set(event.call_id, [...(byCall.get(event.call_id) ?? []), seq]);
    else items.push({ kind: "其他", seqs: [seq], text: `${event.type}（第 ${seq} 条）` });
  }
  for (const [via, list] of byVia) items.push({ kind: "接受的改动", seqs: list, text: `你接受的“${loaded.byId.get(via)?.summary ?? via}”` });
  for (const [callId, list] of byCall) {
    const first = events.get(list[0] ?? -1);
    items.push({ kind: "Agent 的写入", seqs: list, text: `${first === undefined ? "Agent" : actorName(first.actor)} 在 ${first?.at ?? ""} 的写入（${list.length} 条，调用 ${callId}）` });
  }
  return items;
}

/** 撤回（G18）：撤回接受 = 回滚；撤回拒绝 = 依赖它而失效的改动恢复、意见作废。 */
export function undo(ctx: OpContext, decisionId: string, confirm?: readonly number[]): DecideResult {
  const { library } = ctx;
  const loaded = loadQueue(library.state);
  const decision = loaded.allDecisions.find((row) => row.id === decisionId);
  if (decision === undefined) return { ok: false, errors: [errorDetail("NOT_FOUND", decisionId)] };
  if (decision.undone) return { ok: false, errors: [errorDetail("FORMAT_INVALID", decisionId, { detail: "这个决定已经撤回过" })] };
  const voided = library.ledger.voided();
  const accepted = library.ledger.readEvents(Math.max(0, (loaded.byId.get(decision.proposalId)?.seq ?? 1) - 1)).filter((event) => event.via === decision.proposalId && !voided.has(event.seq));
  if (decision.decision === "拒绝" || accepted.length === 0) {
    library.write([{ type: "review_undone", actor: "user", at: ctx.at, payload: { decision_id: decisionId } }]);
    return { ok: true, errors: [], decision_id: decisionId };
  }
  const undoSeqs = new Set(accepted.map((event) => event.seq));
  const closure = closureOf(ctx, undoSeqs);
  if (closure.seqs.length > 0) {
    const provided = [...(confirm ?? [])].sort((left, right) => left - right);
    const same = provided.length === closure.seqs.length && provided.every((seq, index) => seq === closure.seqs[index]);
    if (!same) return { ok: false, errors: [errorDetail("UNDO_BLOCKED", decisionId, { events: closure.seqs })], closure: describeClosure(ctx, closure.seqs, closure.events), closure_seqs: closure.seqs };
  }
  // 闭包里来自别的被接受改动的事件：那几次决定一起撤回
  const dependent = new Set<string>();
  for (const seq of closure.seqs) {
    const via = closure.events.get(seq)?.via;
    const other = via === null || via === undefined ? undefined : loaded.decisions.get(via);
    if (other !== undefined) dependent.add(other.id);
  }
  const all = [...undoSeqs, ...closure.seqs];
  library.atomically(() => {
    const stored = library.write([decisionId, ...dependent].map((id) => ({ type: "review_undone", actor: "user", at: ctx.at, payload: { decision_id: id } })));
    library.ledger.addVoided(all, stored[0]?.seq ?? library.state.seq);
    library.reload(Math.min(...all));
  });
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
  readonly auto_applied: number;
  /** 这一轮选的目标和各自的进度。 */
  readonly goals: Array<{ goal: ReviewGoal; checked: number; total: number }>;
}

/** 复核时间线（R13）：每次复核一行，新的在上。 */
export function timeline(ctx: OpContext, loaded = loadQueue(ctx.library.state), views = queue(ctx, loaded)): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const summaries = runSummaries(ctx);
  const latest = new Map<string, string>();
  for (const proposal of loaded.proposals) latest.set(proposal.runId, proposal.at);
  const counts = new Map<string, { proposals: number; pending: number; auto_applied: number }>();
  for (const view of views) {
    const row = counts.get(view.run_id) ?? { proposals: 0, pending: 0, auto_applied: 0 };
    row.proposals++;
    if (isOpen(view.status)) row.pending++;
    if (view.autoApplied && view.status === "已接受") row.auto_applied++;
    counts.set(view.run_id, row);
  }
  for (const run of ctx.library.state.review.runs.values()) {
    const runId = run.payload.run_id;
    const current = summaries.get(runId);
    const goals = current?.goals ?? [];
    rows.push({
      run_id: runId,
      started_at: run.at,
      started_seq: run.seq,
      finished: current?.finished ?? false,
      checked: goals.reduce((n, item) => n + item.checked, 0),
      total: goals.reduce((n, item) => n + item.total, 0),
      last_activity: latest.get(runId) ?? run.at,
      ...(counts.get(runId) ?? { proposals: 0, pending: 0, auto_applied: 0 }),
      goals,
    });
  }
  return rows.sort((left, right) => right.started_seq - left.started_seq);
}
