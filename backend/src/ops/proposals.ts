/**
 * 评审队列的公共部分（事件与派生值 3.5；规则总表 G6–G13）：改动与决定都在内存里（state.review），
 * 状态、依赖每次现算，永远反映当前库，不存任何判定结果。
 */
import type { EventOf } from "../../../shared/schema/event-schemas";
import type { ReviewGoal } from "../../../shared/schema/events";
import { changeFingerprint } from "../../../shared/text";
import type { LibraryState } from "../engine/state";

export type ProposalStatus = "待处理" | "已接受" | "已拒绝" | "已失效（被取代）" | "已失效（依赖被拒）" | "需重新检查" | "需先接受依赖";

export interface InnerEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export interface Proposal {
  readonly id: string;
  readonly runId: string;
  readonly target: string;
  readonly seq: number;
  readonly at: string;
  readonly submitter: string;
  /** 接受后要追加的记录事件（取代时含子节点的移动）。 */
  readonly events: readonly InnerEvent[];
  readonly summary: string;
  readonly reason: string;
  readonly cites: ReadonlyArray<{ source_id: string; quote: string }>;
  readonly sentenceMap: ReadonlyArray<{ old: number[]; new: number[] }> | null;
  readonly overlap: { readonly pending_id: string; readonly mode: "继续" | "取代" } | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly aspect: string;
  readonly fingerprint: string;
  /** 提出它的复核目标（旧改动没有，按“可信”）。 */
  readonly goal: ReviewGoal;
}

export interface Decision {
  readonly id: string;
  readonly proposalId: string;
  readonly decision: "接受" | "拒绝" | "修改后接受" | "二选一";
  readonly seq: number;
  readonly comment: string | null;
  readonly auto: boolean;
  readonly undone: boolean;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 改动改的是“哪一处”（G9 判重叠、2.7 改动指纹用）。 */
export function aspectOf(event: InnerEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case "content_revised":
      return `content:${str(payload["aspect"])}`;
    case "record_moved":
      return "position";
    case "record_superseded":
      return "supersede";
    case "relation_added": {
      const type = str(payload["type"]);
      const ends = [str(payload["from"]), str(payload["to"])];
      if (type === "矛盾" || type === "相关") ends.sort();
      return `relation:${type}:${ends.join("→")}`;
    }
    case "relation_withdrawn":
      return `relation_withdrawn:${str(payload["relation_id"])}`;
    case "decision_marked":
    case "decision_unmarked":
      return "decision";
    case "root_state_updated":
      return "root_state";
    case "record_created":
      return `create:${str(payload["parent_id"])}:${str(payload["title"])}`;
    default:
      return event.type;
  }
}

/** 改动的新值（2.7 改动指纹的第三项）。 */
function valueOf(event: InnerEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case "content_revised": {
      const value = payload["value"];
      return typeof value === "string" ? value : JSON.stringify(value ?? null);
    }
    case "record_moved":
      return str(payload["new_parent_id"]);
    case "record_superseded":
      return str(payload["new_id"]);
    case "decision_marked":
      return "marked";
    case "decision_unmarked":
      return "unmarked";
    case "root_state_updated":
      return `${str(payload["goal"])}\n${str(payload["progress"])}`;
    case "record_created":
      return JSON.stringify(payload["key_points"] ?? []);
    default:
      return "";
  }
}

export function proposalFingerprint(target: string, event: InnerEvent): string {
  return changeFingerprint(target, aspectOf(event), valueOf(event));
}

function toProposal(event: EventOf<"proposal_submitted">): Proposal {
  const payload = event.payload;
  const events = (payload.events ?? [payload.event]).map((inner) => ({ type: inner.type, payload: { ...inner.payload } }));
  const first = events[0] ?? { type: "", payload: {} };
  return {
    id: payload.proposal_id,
    runId: payload.run_id,
    target: payload.target,
    seq: event.seq,
    at: event.at,
    submitter: event.actor,
    events,
    summary: payload.summary,
    reason: payload.reason,
    cites: payload.cites,
    sentenceMap: payload.sentence_map ?? null,
    overlap: payload.overlap ?? null,
    before: payload.before ?? null,
    after: payload.after ?? null,
    aspect: aspectOf(first),
    fingerprint: proposalFingerprint(payload.target, first),
    goal: payload.goal ?? "可信",
  };
}

export interface Queue {
  readonly state: LibraryState;
  readonly proposals: readonly Proposal[];
  readonly byId: ReadonlyMap<string, Proposal>;
  /** 每处改动当前有效的决定（撤回过的不算；撤回后再决定的，取最后一次）。 */
  readonly decisions: ReadonlyMap<string, Decision>;
  /** 全部决定（含被撤回的），按决定的先后。 */
  readonly allDecisions: readonly Decision[];
  /** 只供本次读取的索引；下次读取从当前事件重新构造。 */
  readonly dependencies: ReadonlyMap<string, readonly string[]>;
  readonly replaced: ReadonlySet<string>;
  /** 仅在单次批量接受中使用，此时只有决定会追加，不会新增建议或撤回。 */
  syncNewDecisions(): void;
}

export function loadQueue(state: LibraryState): Queue {
  const proposals = [...state.review.proposals.values()].map(toProposal).sort((left, right) => left.seq - right.seq);
  const allDecisions: Decision[] = [];
  const decisions = new Map<string, Decision>();
  const syncNewDecisions = (): void => {
    while (allDecisions.length < state.review.decisions.length) {
      const event = state.review.decisions[allDecisions.length]!;
      const decision = {
        id: event.id,
        proposalId: event.payload.proposal_id,
        decision: event.payload.decision,
        seq: event.seq,
        comment: event.payload.comment ?? null,
        auto: event.payload.auto === true,
        undone: state.review.undone.has(event.id),
      };
      allDecisions.push(decision);
      if (!decision.undone) decisions.set(decision.proposalId, decision);
    }
  };
  syncNewDecisions();
  const byId = new Map(proposals.map((proposal) => [proposal.id, proposal]));
  const creators = new Map<string, string[]>();
  const dependencies = new Map<string, string[]>();
  const replaced = new Set<string>();
  for (const proposal of proposals) {
    const deps = new Set<string>();
    if (proposal.overlap?.mode === "继续") deps.add(proposal.overlap.pending_id);
    if (proposal.overlap?.mode === "取代" && (byId.get(proposal.overlap.pending_id)?.seq ?? Infinity) < proposal.seq) replaced.add(proposal.overlap.pending_id);
    const referenced = new Set([proposal.target]);
    for (const event of proposal.events) {
      for (const key of ["record_id", "parent_id", "new_parent_id", "old_id", "new_id", "from", "to"]) {
        const value = event.payload[key];
        if (typeof value === "string") referenced.add(value);
      }
    }
    for (const id of referenced) for (const creator of creators.get(id) ?? []) deps.add(creator);
    deps.delete(proposal.id);
    dependencies.set(proposal.id, [...deps].sort());
    for (const event of proposal.events) {
      const id = event.type === "record_created" ? event.payload["record_id"] : undefined;
      if (typeof id === "string") {
        const list = creators.get(id) ?? [];
        list.push(proposal.id);
        creators.set(id, list);
      }
    }
  }
  return { state, proposals, byId, decisions, allDecisions, dependencies, replaced, syncNewDecisions };
}

/** G8：依赖由程序推出——基于某处改动继续，或引用了某处更早改动新建的记录。依赖只指向更早的改动，必定无环。 */
export function dependenciesOf(queue: Queue, proposal: Proposal): string[] {
  return [...(queue.dependencies.get(proposal.id) ?? [])];
}

/** G11：提出之后目标又被改过（它所依赖的改动接受时带进来的事件不算）。内容和关系看语义变化，移动看位置变化。 */
function stale(queue: Queue, proposal: Proposal, deps: readonly string[]): boolean {
  const allowed = new Set([...deps, proposal.id]);
  const moving = proposal.events[0]?.type === "record_moved";
  return (queue.state.review.watch.get(proposal.target) ?? []).some(
    (change) => change.seq > proposal.seq && !(change.via !== null && allowed.has(change.via)) && change.position === moving,
  );
}

/** 事件与派生值 3.5 的状态判定，按顺序。 */
export function statusOf(queue: Queue, proposal: Proposal, seen: Set<string> = new Set()): ProposalStatus {
  const decision = queue.decisions.get(proposal.id);
  if (decision !== undefined) return decision.decision === "拒绝" ? "已拒绝" : "已接受";
  // G10：被后来的改动以“取代”方式覆盖就撤下；取代它的那条后来被拒，它也不回来（你看的是新的那条）
  if (queue.replaced.has(proposal.id)) return "已失效（被取代）";
  const deps = dependenciesOf(queue, proposal);
  seen.add(proposal.id);
  for (const depId of deps) {
    if (queue.decisions.get(depId)?.decision === "拒绝") return "已失效（依赖被拒）";
    const dep = queue.byId.get(depId);
    if (dep !== undefined && !seen.has(depId) && statusOf(queue, dep, seen).startsWith("已失效")) return "已失效（依赖被拒）";
  }
  if (stale(queue, proposal, deps)) return "需重新检查";
  if (deps.some((depId) => !queue.decisions.has(depId))) return "需先接受依赖";
  return "待处理";
}

export function isOpen(status: ProposalStatus): boolean {
  return status === "待处理" || status === "需先接受依赖";
}
