/** 队列索引与按定义逐条扫描相等；不涉及提案写入规则。 */
import { expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { parseEvent } from "../../../shared/schema/event-schemas";
import { apply } from "../../src/engine/apply";
import { createState } from "../../src/engine/state";
import { dependenciesOf, loadQueue, statusOf, type Proposal, type ProposalStatus, type Queue } from "../../src/ops/proposals";
import { asStoredEvents, baseScenario, makeRandom } from "../support/scenario";

/** 9190b8d 的逐条扫描算法；不读取待测实现的新索引。 */
function scannedDependencies(queue: Queue, proposal: Proposal): string[] {
  const deps = new Set<string>();
  if (proposal.overlap?.mode === "继续") deps.add(proposal.overlap.pending_id);
  const referenced = new Set([proposal.target]);
  for (const event of proposal.events) for (const key of ["record_id", "parent_id", "new_parent_id", "old_id", "new_id", "from", "to"]) {
    const value = event.payload[key];
    if (typeof value === "string") referenced.add(value);
  }
  for (const other of queue.proposals) {
    if (other.seq >= proposal.seq) break;
    for (const event of other.events) {
      const created = event.type === "record_created" ? event.payload["record_id"] : undefined;
      if (typeof created === "string" && referenced.has(created)) deps.add(other.id);
    }
  }
  deps.delete(proposal.id);
  return [...deps].sort();
}

/** 同一提交的状态判定，替代、依赖和过期都直接扫描。 */
function scannedStatus(queue: Queue, proposal: Proposal, seen = new Set<string>()): ProposalStatus {
  const decision = queue.decisions.get(proposal.id);
  if (decision !== undefined) return decision.decision === "拒绝" ? "已拒绝" : "已接受";
  if (queue.proposals.some((other) => other.seq > proposal.seq && other.overlap?.pending_id === proposal.id && other.overlap.mode === "取代")) return "已失效（被取代）";
  const deps = scannedDependencies(queue, proposal);
  seen.add(proposal.id);
  for (const depId of deps) {
    if (queue.decisions.get(depId)?.decision === "拒绝") return "已失效（依赖被拒）";
    const dep = queue.byId.get(depId);
    if (dep !== undefined && !seen.has(depId) && scannedStatus(queue, dep, seen).startsWith("已失效")) return "已失效（依赖被拒）";
  }
  const allowed = new Set([...deps, proposal.id]);
  const moving = proposal.events[0]?.type === "record_moved";
  if ((queue.state.review.watch.get(proposal.target) ?? []).some((change) => change.seq > proposal.seq && !(change.via !== null && allowed.has(change.via)) && change.position === moving)) return "需重新检查";
  if (deps.some((depId) => !queue.decisions.has(depId))) return "需先接受依赖";
  return "待处理";
}

test("依赖索引 = 扫描全部更早提案；只认事件引用的记录，并保留全部创建者", () => {
  const random = makeRandom(108);
  const events: NewEvent[] = Array.from({ length: 200 }, (_, i) => ({
    type: "proposal_submitted", actor: "agent:test", at: "2026-10-27T00:00:00Z",
    payload: {
      proposal_id: `p${i}`, run_id: "run", target: `r${Math.floor(random() * 30)}`,
      event: { type: "record_created", payload: { record_id: `r${Math.floor(random() * 30)}`, parent_id: `r${Math.floor(random() * 30)}` } },
      events: [
        { type: "record_created", payload: { record_id: `r${Math.floor(random() * 30)}` } },
        { type: "relation_added", payload: { from: `r${Math.floor(random() * 30)}`, to: `r${Math.floor(random() * 30)}` } },
      ],
      ...(i > 0 ? { overlap: { pending_id: `p${Math.floor(random() * i)}`, mode: random() > 0.5 ? "继续" : "取代" } } : {}),
      base_versions: {}, summary: "索引测试", reason: "生成", cites: [],
    },
  }));
  const state = createState();
  for (const stored of asStoredEvents(events)) apply(state, parseEvent(stored));
  const queue = loadQueue(state);
  for (const proposal of queue.proposals) {
    expect(dependenciesOf(queue, proposal)).toEqual(scannedDependencies(queue, proposal));
    const replaced = queue.proposals.some((p) => p.seq > proposal.seq && p.overlap?.mode === "取代" && p.overlap.pending_id === proposal.id);
    expect(queue.replaced.has(proposal.id)).toBe(replaced);
    if (replaced) expect(statusOf(queue, proposal)).toBe("已失效（被取代）");
    expect(statusOf(queue, proposal)).toBe(scannedStatus(queue, proposal));
  }
});

test("逐个追加后与旧实现对照：七种状态、决定撤回、取代不可复活、版本过期和依赖带入的变化", () => {
  const state = createState();
  const actor = "agent:test";
  const at = "2026-10-27T00:00:00Z";
  const seen = new Set<ProposalStatus>();
  let seq = 0;
  const append = (event: NewEvent): string => {
    seq += 1;
    const stored = asStoredEvents([event])[0];
    if (stored === undefined) throw new Error("测试事件缺失");
    const id = `ev_${seq}`;
    apply(state, parseEvent({ ...stored, id, seq }));
    const queue = loadQueue(state);
    for (const proposal of queue.proposals) {
      const expected = scannedStatus(queue, proposal);
      expect(statusOf(queue, proposal)).toBe(expected);
      expect(dependenciesOf(queue, proposal)).toEqual(scannedDependencies(queue, proposal));
      seen.add(expected);
    }
    return id;
  };
  for (const event of baseScenario()) append(event);
  const currentStatus = (id: string): ProposalStatus => {
    const queue = loadQueue(state);
    const proposal = queue.byId.get(id);
    if (proposal === undefined) throw new Error(`测试提案 ${id} 缺失`);
    return statusOf(queue, proposal);
  };
  const propose = (id: string, overlap?: { pending_id: string; mode: "继续" | "取代" }, moving = false): void => {
    append({ type: "proposal_submitted", actor, at, payload: {
      proposal_id: id, run_id: "run", target: "r2",
      event: moving ? { type: "record_moved", payload: { record_id: "r2", new_parent_id: "r3" } } : { type: "content_revised", payload: { record_id: "r2", aspect: "title", value: id } },
      ...(overlap === undefined ? {} : { overlap }), base_versions: {}, summary: id, reason: "测试", cites: [],
    } });
  };
  const decide = (id: string, decision: "接受" | "拒绝"): string => append({ type: "review_decided", actor: "user", at, payload: { proposal_id: id, decision } });
  propose("p0");
  propose("p1", { pending_id: "p0", mode: "继续" });
  const rejected = decide("p0", "拒绝");
  append({ type: "review_undone", actor: "user", at, payload: { decision_id: rejected } });
  decide("p0", "接受");
  // 依赖接受时带入的变化不使 p1 过期；普通内容变化会。
  append({ type: "content_revised", actor, at, via: "p0", payload: { record_id: "r2", aspect: "detail", value: "依赖带入" } });
  expect(currentStatus("p1")).toBe("待处理");
  propose("p2");
  propose("p3", { pending_id: "p2", mode: "取代" });
  decide("p3", "拒绝");
  expect(currentStatus("p2")).toBe("已失效（被取代）");
  append({ type: "content_revised", actor, at, payload: { record_id: "r2", aspect: "detail", value: "普通修订" } });
  propose("p4", undefined, true);
  append({ type: "content_revised", actor, at, payload: { record_id: "r2", aspect: "detail", value: "文字不使移动提案过期" } });
  expect(currentStatus("p4")).toBe("待处理");
  append({ type: "record_moved", actor, at, payload: { record_id: "r2", new_parent_id: "r3" } });
  const all: ProposalStatus[] = ["待处理", "已接受", "已拒绝", "已失效（被取代）", "已失效（依赖被拒）", "需重新检查", "需先接受依赖"];
  expect([...seen].sort()).toEqual(all.sort());
});
