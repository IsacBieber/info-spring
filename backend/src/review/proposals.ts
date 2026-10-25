/**
 * 评审队列的公共部分（事件与派生值 3.5；规则总表 G6–G13）：从事件读出改动与决定，现算状态和依赖。
 * 不存任何派生结果：分组、状态、依赖每次现算，永远反映当前库。
 */
import type { StoredEvent } from "../../../shared/schema/events";
import { changeFingerprint } from "../../../shared/text";
import type { Store } from "../store/store";

export type ProposalStatus =
  | "待处理"
  | "已接受"
  | "已拒绝"
  | "已失效（被取代）"
  | "已失效（依赖被拒）"
  | "需重新检查"
  | "需先接受依赖";

export interface InnerEvent {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export interface ProposalRow {
  readonly proposal_id: string;
  readonly run_id: string;
  readonly target: string;
  readonly seq: number;
  readonly at: string;
  readonly submitter: string;
  /** 接受后要追加的记录事件（取代时含子节点的移动）。 */
  readonly events: readonly InnerEvent[];
  readonly base: { readonly semantic: number | null; readonly position: number | null };
  readonly summary: string;
  readonly reason: string;
  readonly cites: ReadonlyArray<{ source_id: string; quote: string }>;
  readonly sentenceMap: ReadonlyArray<{ old: number[]; new: number[] }> | null;
  readonly overlap: { readonly pending_id: string; readonly mode: "继续" | "取代" } | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly aspect: string;
  readonly fingerprint: string;
}

export interface DecisionRow {
  readonly decisionId: string;
  readonly proposalId: string;
  readonly decision: "接受" | "拒绝" | "修改后接受" | "二选一";
  readonly seq: number;
  readonly comment: string | null;
  readonly undone: boolean;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 改动改的是“哪一处”（G9 判重叠、2.7 改动指纹用）。 */
export function aspectOf(event: InnerEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case "content_revised":
      return `content:${asString(payload["aspect"])}`;
    case "record_moved":
      return "position";
    case "record_superseded":
      return "supersede";
    case "relation_added": {
      const type = asString(payload["type"]);
      const ends = [asString(payload["from"]), asString(payload["to"])];
      if (type === "矛盾" || type === "相关") ends.sort();
      return `relation:${type}:${ends.join("→")}`;
    }
    case "relation_withdrawn":
      return `relation_withdrawn:${asString(payload["relation_id"])}`;
    case "decision_marked":
    case "decision_unmarked":
      return "decision";
    case "root_state_updated":
      return "root_state";
    case "record_created":
      return `create:${asString(payload["parent_id"])}:${asString(payload["title"])}`;
    default:
      return event.type;
  }
}

/** 改动的新值（2.7 改动指纹的第三项）。 */
export function valueOf(event: InnerEvent): string {
  const payload = event.payload;
  switch (event.type) {
    case "content_revised": {
      const value = payload["value"];
      return typeof value === "string" ? value : JSON.stringify(value ?? null);
    }
    case "record_moved":
      return asString(payload["new_parent_id"]);
    case "record_superseded":
      return asString(payload["new_id"]);
    case "decision_marked":
      return "marked";
    case "decision_unmarked":
      return "unmarked";
    case "root_state_updated":
      return `${asString(payload["goal"])}\n${asString(payload["progress"])}`;
    case "record_created":
      return JSON.stringify(payload["key_points"] ?? []);
    default:
      return "";
  }
}

export function proposalFingerprint(target: string, event: InnerEvent): string {
  return changeFingerprint(target, aspectOf(event), valueOf(event));
}

function innerEvents(payload: Record<string, unknown>): InnerEvent[] {
  const list = payload["events"];
  const raw = Array.isArray(list) ? list : payload["event"] === undefined ? [] : [payload["event"]];
  return raw.flatMap((item) => {
    if (item === null || typeof item !== "object") return [];
    const event = item as { type?: unknown; payload?: unknown };
    if (typeof event.type !== "string" || event.payload === null || typeof event.payload !== "object") return [];
    return [{ type: event.type, payload: { ...(event.payload as Record<string, unknown>) } }];
  });
}

function baseOf(payload: Record<string, unknown>, target: string): ProposalRow["base"] {
  const base = (payload["base_versions"] ?? {}) as Record<string, unknown>;
  const semantic = typeof base["semantic"] === "number" ? base["semantic"] : typeof base[target] === "number" ? (base[target] as number) : null;
  const position = typeof base["position"] === "number" ? base["position"] : null;
  return { semantic, position };
}

export function proposalFromEvent(event: StoredEvent): ProposalRow {
  const payload = event.payload;
  const target = asString(payload["target"]);
  const events = innerEvents(payload);
  const first = events[0] ?? { type: "", payload: {} };
  const overlap = payload["overlap"] as { pending_id?: unknown; mode?: unknown } | undefined;
  const sentenceMap = payload["sentence_map"];
  return {
    proposal_id: asString(payload["proposal_id"]),
    run_id: asString(payload["run_id"]),
    target,
    seq: event.seq,
    at: event.at,
    submitter: event.actor,
    events,
    base: baseOf(payload, target),
    summary: asString(payload["summary"]),
    reason: asString(payload["reason"]),
    cites: Array.isArray(payload["cites"]) ? (payload["cites"] as Array<{ source_id: string; quote: string }>) : [],
    sentenceMap: Array.isArray(sentenceMap) ? (sentenceMap as Array<{ old: number[]; new: number[] }>) : null,
    overlap:
      overlap !== undefined && typeof overlap.pending_id === "string" && (overlap.mode === "继续" || overlap.mode === "取代")
        ? { pending_id: overlap.pending_id, mode: overlap.mode }
        : null,
    before: typeof payload["before"] === "string" ? payload["before"] : null,
    after: typeof payload["after"] === "string" ? payload["after"] : null,
    aspect: aspectOf(first),
    fingerprint: proposalFingerprint(target, first),
  };
}

export function loadProposals(store: Store): ProposalRow[] {
  return store.readEventsOfType("proposal_submitted").map(proposalFromEvent);
}

/** 每处改动当前有效的决定（撤回过的决定不算；撤回后再决定的，取最后一次）。 */
export function loadDecisions(store: Store): Map<string, DecisionRow> {
  const undone = new Set(store.readEventsOfType("review_undone").map((event) => asString(event.payload["decision_id"])));
  const result = new Map<string, DecisionRow>();
  for (const event of store.readEventsOfType("review_decided")) {
    const proposalId = asString(event.payload["proposal_id"]);
    const row: DecisionRow = {
      decisionId: event.id,
      proposalId,
      decision: event.payload["decision"] as DecisionRow["decision"],
      seq: event.seq,
      comment: typeof event.payload["comment"] === "string" ? event.payload["comment"] : null,
      undone: undone.has(event.id),
    };
    if (!row.undone) result.set(proposalId, row);
    else if (!result.has(proposalId)) result.set(proposalId, row);
  }
  return result;
}

/** 有效（没撤回）的决定。 */
function liveDecision(decisions: ReadonlyMap<string, DecisionRow>, proposalId: string): DecisionRow | null {
  const decision = decisions.get(proposalId);
  return decision === undefined || decision.undone ? null : decision;
}

/** G8：依赖由程序推出，只指向更早的改动，所以必定无环。 */
export function dependenciesOf(proposals: readonly ProposalRow[], proposal: ProposalRow): string[] {
  const deps = new Set<string>();
  if (proposal.overlap?.mode === "继续") deps.add(proposal.overlap.pending_id);
  const referenced = new Set<string>([proposal.target]);
  for (const event of proposal.events) {
    for (const key of ["record_id", "parent_id", "new_parent_id", "old_id", "new_id", "from", "to"]) {
      const value = event.payload[key];
      if (typeof value === "string") referenced.add(value);
    }
  }
  for (const other of proposals) {
    if (other.seq >= proposal.seq) continue;
    for (const event of other.events) {
      if (event.type !== "record_created") continue;
      const created = event.payload["record_id"];
      if (typeof created === "string" && referenced.has(created)) deps.add(other.proposal_id);
    }
  }
  deps.delete(proposal.proposal_id);
  return [...deps].sort();
}

/** 一条记录在某个事件序号之后被谁改过：语义变化（内容、关系、取代、决定）和位置变化分开记。 */
interface Change {
  readonly seq: number;
  readonly via: string | null;
  readonly position: boolean;
}

export interface QueueContext {
  readonly store: Store;
  readonly proposals: readonly ProposalRow[];
  readonly decisions: ReadonlyMap<string, DecisionRow>;
  readonly changes: ReadonlyMap<string, readonly Change[]>;
}

const SEMANTIC_KEYS = ["record_id", "old_id", "new_id", "from", "to"] as const;

/** 从最早的改动之后，逐条记下每条记录被哪些事件改过（作废的事件不算）。 */
export function buildQueueContext(store: Store): QueueContext {
  const proposals = loadProposals(store);
  const decisions = loadDecisions(store);
  const changes = new Map<string, Change[]>();
  const firstSeq = proposals.reduce((min, proposal) => Math.min(min, proposal.seq), Number.POSITIVE_INFINITY);
  if (Number.isFinite(firstSeq)) {
    const relationEnds = new Map<string, [string, string]>();
    for (const row of store.db.query("SELECT relation_id, from_id, to_id FROM d_p7_relations").all() as Array<{ relation_id: string; from_id: string; to_id: string }>) {
      relationEnds.set(row.relation_id, [row.from_id, row.to_id]);
    }
    const add = (recordId: string, change: Change): void => {
      const list = changes.get(recordId) ?? [];
      list.push(change);
      changes.set(recordId, list);
    };
    const recordTypes = [
      "content_revised", "record_moved", "record_superseded", "relation_added", "relation_withdrawn",
      "decision_marked", "decision_unmarked", "root_state_updated", "record_created",
    ] as const;
    for (const event of store.readEventsOfType(recordTypes, { afterSeq: firstSeq, includeVoided: false })) {
      if (event.type === "record_moved") {
        add(String(event.payload["record_id"] ?? ""), { seq: event.seq, via: event.via, position: true });
        continue;
      }
      for (const key of SEMANTIC_KEYS) {
        const value = event.payload[key];
        if (typeof value === "string") add(value, { seq: event.seq, via: event.via, position: false });
      }
      if (event.type === "relation_added") {
        relationEnds.set(String(event.payload["relation_id"] ?? ""), [String(event.payload["from"] ?? ""), String(event.payload["to"] ?? "")]);
      }
      if (event.type === "relation_withdrawn") {
        const ends = relationEnds.get(String(event.payload["relation_id"] ?? ""));
        if (ends !== undefined) for (const end of ends) add(end, { seq: event.seq, via: event.via, position: false });
      }
    }
  }
  return { store, proposals, decisions, changes };
}

/**
 * G11：改动提出之后，目标记录又被改过（不算它所依赖的改动被接受时带进来的事件），
 * 改动就是按旧版本写的，标为“需重新检查”。内容和关系看语义变化，移动看位置变化。
 */
function staleSince(ctx: QueueContext, proposal: ProposalRow, deps: readonly string[]): boolean {
  const allowed = new Set(deps);
  const moving = proposal.events[0]?.type === "record_moved";
  for (const change of ctx.changes.get(proposal.target) ?? []) {
    if (change.seq <= proposal.seq) continue;
    if (change.via !== null && (allowed.has(change.via) || change.via === proposal.proposal_id)) continue;
    if (moving ? change.position : !change.position) return true;
  }
  return false;
}

/** 事件与派生值 3.5 的状态判定，按顺序。 */
export function statusOf(ctx: QueueContext, proposal: ProposalRow, seen: Set<string> = new Set()): ProposalStatus {
  const decision = liveDecision(ctx.decisions, proposal.proposal_id);
  if (decision !== null) return decision.decision === "拒绝" ? "已拒绝" : "已接受";
  for (const other of ctx.proposals) {
    if (other.seq <= proposal.seq) continue;
    // G10：被后来的改动以“取代”方式覆盖就撤下；取代它的改动后来被拒，它也不回来（你看的是新的那条）
    if (other.overlap?.pending_id === proposal.proposal_id && other.overlap.mode === "取代") return "已失效（被取代）";
  }
  const deps = dependenciesOf(ctx.proposals, proposal);
  seen.add(proposal.proposal_id);
  for (const depId of deps) {
    if (liveDecision(ctx.decisions, depId)?.decision === "拒绝") return "已失效（依赖被拒）";
    const dep = ctx.proposals.find((candidate) => candidate.proposal_id === depId);
    if (dep !== undefined && !seen.has(depId) && statusOf(ctx, dep, seen).startsWith("已失效")) return "已失效（依赖被拒）";
  }
  if (staleSince(ctx, proposal, deps)) return "需重新检查";
  for (const depId of deps) {
    if (liveDecision(ctx.decisions, depId) === null) return "需先接受依赖";
  }
  return "待处理";
}
