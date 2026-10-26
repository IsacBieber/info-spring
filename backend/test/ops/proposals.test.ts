/** 队列索引与按定义逐条扫描相等；不涉及提案写入规则。 */
import { expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { parseEvent } from "../../../shared/schema/event-schemas";
import { apply } from "../../src/engine/apply";
import { createState } from "../../src/engine/state";
import { dependenciesOf, loadQueue, statusOf } from "../../src/ops/proposals";
import { asStoredEvents, makeRandom } from "../support/scenario";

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
    const refs = new Set([proposal.target]);
    for (const event of proposal.events) for (const key of ["record_id", "parent_id", "new_parent_id", "old_id", "new_id", "from", "to"]) {
      const id = event.payload[key];
      if (typeof id === "string") refs.add(id);
    }
    const expected = new Set<string>();
    if (proposal.overlap?.mode === "继续") expected.add(proposal.overlap.pending_id);
    for (const earlier of queue.proposals.filter((p) => p.seq < proposal.seq)) {
      if (earlier.events.some((e) => e.type === "record_created" && typeof e.payload["record_id"] === "string" && refs.has(e.payload["record_id"]))) expected.add(earlier.id);
    }
    expect(dependenciesOf(queue, proposal)).toEqual([...expected].sort());
    const replaced = queue.proposals.some((p) => p.seq > proposal.seq && p.overlap?.mode === "取代" && p.overlap.pending_id === proposal.id);
    expect(queue.replaced.has(proposal.id)).toBe(replaced);
    if (replaced) expect(statusOf(queue, proposal)).toBe("已失效（被取代）");
  }
});
