/**
 * 复核与评审（测试方案 T-50 至 T-58）。
 * 改动一律经 review_submit 提出（不直接写 proposal_submitted 事件），这样测到的是真实路径。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { ProposalInput } from "../../../shared/schema/requests";
import type { Library as Store } from "../../src/engine/library";
import { acceptGroup, acceptLossless, comments, decide, decisionOf, queue, timeline, undo } from "../../src/ops/queue";
import { loadQueue } from "../../src/ops/proposals";
import { checklist, finish, go, goalsOf, next, pause, planBlock, start, status, submit, type BlockResult } from "../../src/ops/review";
import { commit } from "../../src/ops/write";
import { SOURCE_TEXT, asStoredEvents } from "../support/scenario";
import { asAgent, asUser, ctxOf, getRow, openTempStore } from "../support/helpers";

const AUTHOR = "agent:writer#w1";
const REVIEWER = "agent:reviewer";
const AT = "2026-10-26T12:00:00+08:00";
const SOURCE2 = "实验一共跑了 20 次。只有在预热之后才收敛。冷启动没有测。";

/** 一个小库：根 R（引原文 s1），下面 A（引 s2）、B、C；A 下面 A1。全部由 AUTHOR 写。 */
function library(): NewEvent[] {
  const created = (id: string, parent: string | null, title: string, keyPoints: Array<{ kp_id: string; text: string; cite?: { source_id: string; quote: string } }>, detail: string, root = false): NewEvent => ({
    type: "record_created",
    actor: AUTHOR,
    at: AT,
    payload: {
      record_id: id,
      title,
      purpose: `${title}的目的`,
      key_points: keyPoints,
      detail,
      parent_id: parent,
      source_ids: [...new Set(keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])))],
      ...(root ? { root_state: { goal: "目标", progress: "进展", basis: [] } } : {}),
    },
  });
  return [
    { type: "source_captured", actor: AUTHOR, at: AT, payload: { source_id: "s1", kind: "会话", locator: "会话一", text: SOURCE_TEXT, previous_source_id: null } },
    { type: "source_captured", actor: AUTHOR, at: AT, payload: { source_id: "s2", kind: "会话", locator: "会话二", text: SOURCE2, previous_source_id: null } },
    created("R", null, "根记录", [{ kp_id: "k1", text: "苹果好吃", cite: { source_id: "s1", quote: "苹果香蕉都好吃" } }], "根的详细内容。", true),
    created("A", "R", "实验记录", [{ kp_id: "k1", text: "实验跑了 20 次", cite: { source_id: "s2", quote: "实验一共跑了 20 次" } }], "实验一共跑了 20 次。预热之后才收敛。"),
    created("B", "R", "记录乙", [{ kp_id: "k1", text: "乙的结论" }], "乙的详细内容。"),
    created("C", "R", "记录丙", [{ kp_id: "k1", text: "丙的结论" }], "丙的详细内容。"),
    created("A1", "A", "记录丁", [{ kp_id: "k1", text: "丁的结论" }], "丁的详细内容。"),
  ];
}

function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  store.appendEvents(library());
  return { store, cleanup };
}

function block(result: ReturnType<typeof next>): BlockResult {
  if ("ok" in result) throw new Error(JSON.stringify(result.errors));
  return result;
}

/** 对一条记录交“一致”判断所需的完整内容（两个方向都齐）。 */
function judgmentFor(view: BlockResult["block"][number]) {
  return {
    record_id: view.record_id,
    content_version: view.content_version,
    verdict: "一致" as const,
    key_points: view.key_points.map((keyPoint) => ({ kp_id: keyPoint.kp_id, cite: keyPoint.cite, verdict: "一致" as const })),
    uncited: view.uncited_sentences.map((sentence) => ({ sentence_no: sentence.sentence_no, verdict: "不重要" as const })),
  };
}

function runReview(store: Store): string {
  const started = start(asAgent(store, REVIEWER), "全库", ["可信"]);
  if (!started.ok || started.run === undefined) throw new Error("复核没开起来");
  return started.run.run_id;
}

function tokenFor(store: Store, ids: readonly string[]): string {
  return store.issueToken(ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })), AT);
}

function propose(store: Store, runId: string, proposals: ProposalInput[], ids: readonly string[]) {
  return submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [tokenFor(store, ids)], proposals });
}

const titleChange = (target: string, title: string, summary = `把标题改成“${title}”`): ProposalInput => ({
  op: { op: "revise", target, aspect: "title", value: title },
  summary,
  reason: "标题与原文更一致",
  cites: [{ source: "s1", quote: "苹果香蕉都好吃" }],
});

describe("T-50 复核清单与续跑（F1–F4）", () => {
  test("清单是根可达的有效记录（先序）；同一时间只有一次未结束的复核，start 接着它", () => {
    const { store, cleanup } = setup();
    try {
      expect(checklist(store.state)).toEqual(["R", "A", "A1", "B", "C"]);
      const first = start(asAgent(store, REVIEWER), "全库", ["可信"]);
      expect(first.run?.resumed).toBe(false);
      const second = start(asAgent(store, REVIEWER), "全库", ["可信"]);
      expect(second.run?.run_id).toBe(first.run?.run_id ?? "");
      expect(second.run?.resumed).toBe(true);
      expect(status(asAgent(store), first.run?.run_id ?? "").total).toBe(5);
    } finally {
      cleanup();
    }
  });

  test("暂停：没查完也能结束本轮，进度保留；再开一轮从没查的接着查", () => {
    const { store, cleanup } = setup();
    try {
      const first = start(asAgent(store, REVIEWER), "全库", ["可信"]);
      const runId = first.run?.run_id ?? "";
      const paused = pause(asAgent(store, REVIEWER), runId);
      expect(paused.ok).toBe(true);
      if (paused.ok) expect(paused.remaining).toBe(5);
      // 结束后不再占着“未结束的复核”，写库的锁定随之解除
      expect(store.ledger.activeRun()).toBeNull();
      const again = start(asAgent(store, REVIEWER), "全库", ["可信"]);
      expect(again.run?.resumed).toBe(false);
      expect(again.run?.run_id).not.toBe(runId);
      // 暂停过的那一轮也不能再 finish 或被重复暂停
      expect(pause(asAgent(store, REVIEWER), runId).ok).toBe(false);
      expect(finish(asAgent(store, REVIEWER), runId).ok).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("被取代的记录不查，但它下面留在原处的有效记录照查", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([{ type: "record_superseded", actor: AUTHOR, at: AT, payload: { old_id: "A", new_id: "B", children: [{ child_id: "A1", to: "stay" }] } }]);
      expect(checklist(store.state)).toEqual(["R", "A1", "B", "C"]);
    } finally {
      cleanup();
    }
  });
});

describe("T-51 分块（P6）", () => {
  test("块是先序里连续的未查记录，代价不超过预算；复核中被改过的记录会重新出现", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const first = block(next(asAgent(store), runId, 60));
      expect(first.block.length).toBeGreaterThan(0);
      const order = checklist(store.state);
      const ids = first.block.map((record) => record.record_id);
      expect(order.slice(0, ids.length)).toEqual(ids);
      const done = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: first.block.map(judgmentFor) });
      expect(done.ok).toBe(true);
      // 改一条已查过的，它重新变成未查
      store.appendEvents([{ type: "content_revised", actor: AUTHOR, at: AT, payload: { record_id: ids[0] ?? "R", aspect: "detail", value: "改过的详细内容。" } }]);
      expect(status(asAgent(store), runId).remaining).toContain(ids[0] ?? "R");
    } finally {
      cleanup();
    }
  });

  test("在 ≤ 12 个节点的小树上，块数等于穷举所有“先序连续切分”的最少块数", () => {
    // 随机树 + 随机权重，满足 s ≤ w
    let seed = 7;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let round = 0; round < 300; round += 1) {
      const n = 1 + Math.floor(random() * 12);
      const parent: Array<number | null> = [null];
      for (let index = 1; index < n; index += 1) parent.push(Math.floor(random() * index));
      const w = Array.from({ length: n }, () => 1 + Math.floor(random() * 20));
      const s = w.map((value) => Math.floor(random() * (value + 1)));
      const children = new Map<number, number[]>();
      parent.forEach((p, index) => {
        if (p !== null) children.set(p, [...(children.get(p) ?? []), index]);
      });
      const order: number[] = [];
      const visit = (node: number): void => {
        order.push(node);
        for (const child of children.get(node) ?? []) visit(child);
      };
      visit(0);
      const ancestors = (node: number): number[] => {
        const result: number[] = [];
        for (let cursor = parent[node] ?? null; cursor !== null; cursor = parent[cursor] ?? null) result.push(cursor);
        return result;
      };
      const cost = (segment: readonly number[]): number => {
        const inside = new Set(segment);
        const outside = new Set<number>();
        for (const node of segment) for (const ancestor of ancestors(node)) if (!inside.has(ancestor)) outside.add(ancestor);
        return segment.reduce((sum, node) => sum + (w[node] ?? 0), 0) + [...outside].reduce((sum, node) => sum + (s[node] ?? 0), 0);
      };
      const single = Math.max(...order.map((node) => cost([node])));
      const budget = single + Math.floor(random() * 40);
      // 贪心（被测）
      let greedy = 0;
      let rest = order.map(String);
      while (rest.length > 0) {
        const chosen = planBlock(
          rest,
          (id) => w[Number(id)] ?? 0,
          (id) => ancestors(Number(id)).map(String),
          (id) => s[Number(id)] ?? 0,
          budget,
        );
        expect(cost(chosen.map(Number))).toBeLessThanOrEqual(budget);
        greedy += 1;
        rest = rest.slice(chosen.length);
      }
      // 穷举：先序上的最少连续切分（动态规划，等价于穷举全部切法）
      const best = new Array<number>(order.length + 1).fill(Number.POSITIVE_INFINITY);
      best[0] = 0;
      for (let end = 1; end <= order.length; end += 1) {
        for (let begin = 0; begin < end; begin += 1) {
          if (cost(order.slice(begin, end)) <= budget) best[end] = Math.min(best[end] ?? Number.POSITIVE_INFINITY, (best[begin] ?? Number.POSITIVE_INFINITY) + 1);
        }
      }
      expect(greedy).toBe(best[order.length] ?? -1);
    }
  });
});

describe("T-52 判断验收（F5–F7、F12）", () => {
  test("缺一个方向、同一窗口、令牌过时、没读过都被拒；全部查完才能结束", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const first = block(next(asAgent(store), runId, 100_000));
      const root = first.block.find((record) => record.record_id === "R");
      expect(root?.uncited_sentences.map((sentence) => sentence.sentence_no)).toEqual([2, 3]);
      if (root === undefined) throw new Error("没有根");
      const full = judgmentFor(root);
      const missingSentence = { ...full, uncited: full.uncited.slice(1) };
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: [missingSentence] }).errors.map((item) => item.code)).toEqual(["AUDIT_INCOMPLETE"]);
      const missingKeyPoint = { ...full, key_points: [] };
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: [missingKeyPoint] }).errors.map((item) => item.code)).toEqual(["AUDIT_INCOMPLETE"]);
      expect(submit(asAgent(store, AUTHOR), { run_id: runId, tokens: [first.token], judgments: [full] }).errors.map((item) => item.code)).toEqual(["SAME_WINDOW"]);
      // 同一个模型、另一个窗口：独立复核，不拦（这里只看有没有 SAME_WINDOW，令牌等其余检查照常）
      expect(submit(asAgent(store, "agent:writer#w2"), { run_id: runId, tokens: [first.token], judgments: [full] }).errors.map((item) => item.code)).not.toContain("SAME_WINDOW");
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [tokenFor(store, ["B"])], judgments: [full] }).errors.map((item) => item.code)).toEqual(["NOT_READ"]);
      expect(finish(asAgent(store), runId).ok).toBe(false);
      // 读完之后又有人改了关系：语义版本变了，令牌过时
      store.appendEvents([{ type: "relation_added", actor: AUTHOR, at: AT, payload: { relation_id: "x1", type: "相关", from: "R", to: "B", reason: "相关" } }]);
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: [full] }).errors.map((item) => item.code)).toEqual(["STALE_READ"]);
      // 重新取块，全部判完，才能结束
      for (let guard = 0; guard < 10 && !status(asAgent(store), runId).finished; guard += 1) {
        const current = block(next(asAgent(store), runId, 100_000));
        if (current.block.length === 0) break;
        const result = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [current.token], judgments: current.block.map(judgmentFor) });
        expect(result.errors).toEqual([]);
      }
      expect(status(asAgent(store), runId).remaining).toEqual([]);
      expect(finish(asAgent(store), runId).ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("T-53 提出改动（G1–G9）", () => {
  test("多句文字不写逐句对应被拒；含义变动要在说明里写出新旧值；没有引文被拒", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const detail: ProposalInput = {
        op: { op: "revise", target: "A", aspect: "detail", value: "实验一共跑了 16 次。预热之后才收敛。" },
        summary: "把详细内容改清楚",
        reason: "与原文对照",
        cites: [{ source: "s2", quote: "实验一共跑了 20 次" }],
      };
      expect(propose(store, runId, [detail], ["A"]).errors.map((item) => item.code)).toEqual(["NOT_SENTENCE_ALIGNED"]);
      const aligned = { ...detail, sentence_map: [{ old: [1], new: [1] }, { old: [2], new: [2] }] };
      const mismatch = propose(store, runId, [aligned], ["A"]);
      expect(mismatch.errors.map((item) => item.code)).toEqual(["SUMMARY_MISMATCH"]);
      expect(mismatch.errors[0]?.["missing"]).toEqual(["20", "16"]);
      const ok = propose(store, runId, [{ ...aligned, summary: "次数 20 改成 16" }], ["A"]);
      expect(ok.errors).toEqual([]);
      const view = queue(asUser(store)).find((item) => item.proposal_id === ok.proposals[0]);
      expect(view?.group).toBe("含义变动");
      expect(view?.check?.findings).toEqual(["数字变了：20次 → 16次"]);
      expect(propose(store, runId, [{ ...titleChange("B", "乙的记录"), cites: [] }], ["B"]).errors.map((item) => item.code)).toEqual(["CITE_REQUIRED"]);
    } finally {
      cleanup();
    }
  });

  test("只是润色归文字润色组；否定词换了位置算含义变动", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const polish = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      expect(polish.errors).toEqual([]);
      expect(queue(asUser(store)).find((item) => item.proposal_id === polish.proposals[0])?.group).toBe("文字润色");
      store.appendEvents([{ type: "content_revised", actor: AUTHOR, at: AT, payload: { record_id: "C", aspect: "key:k1", value: "丙不是最终结论" } }]);
      const flipped = propose(store, runId, [{ op: { op: "revise", target: "C", aspect: "key:k1", value: "丙是不最终结论" }, summary: "调整“不”的位置", reason: "原文如此", cites: [{ source: "s1", quote: "今天天气不错" }] }], ["C"]);
      expect(flipped.errors).toEqual([]);
      expect(queue(asUser(store)).find((item) => item.proposal_id === flipped.proposals[0])?.group).toBe("含义变动");
    } finally {
      cleanup();
    }
  });

  test("重复的待处理改动丢弃；拒绝过的改法不再提；和待处理改动改同一处必须声明继续或取代；写作检查照样生效", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const first = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const duplicate = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      expect(duplicate.ok).toBe(true);
      expect(duplicate.proposals).toEqual([]);
      expect(duplicate.warnings.map((item) => item.code)).toEqual(["DUPLICATE_DROPPED"]);
      expect(propose(store, runId, [titleChange("B", "乙的记录")], ["B"]).errors.map((item) => item.code)).toEqual(["PENDING_OVERLAP"]);
      const continued = propose(store, runId, [{ ...titleChange("B", "乙的记录"), overlap: { pending_id: first.proposals[0] ?? "", mode: "取代" } }], ["B"]);
      expect(continued.errors).toEqual([]);
      expect(queue(asUser(store)).find((item) => item.proposal_id === first.proposals[0])?.status).toBe("已失效（被取代）");
      expect(decide(asUser(store), continued.proposals[0] ?? "", "拒绝", { comment: "标题保持原样" }).ok).toBe(true);
      const again = propose(store, runId, [titleChange("B", "乙的记录")], ["B"]);
      expect(again.errors.map((item) => item.code)).toEqual(["REJECTED_BEFORE"]);
      expect(again.errors[0]?.["comment"]).toBe("标题保持原样");
      expect(propose(store, runId, [titleChange("C", "丙".repeat(40))], ["C"]).errors.map((item) => item.code)).toEqual(["TOO_LONG"]);
    } finally {
      cleanup();
    }
  });
});

describe("T-54 队列状态与排序（3.5、G19）", () => {
  test("待处理、需先接受依赖、已接受、已拒绝、依赖被拒、需重新检查", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const base = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const continued = propose(store, runId, [{ ...titleChange("B", "乙的记录"), overlap: { pending_id: base.proposals[0] ?? "", mode: "继续" } }], ["B"]);
      const other = propose(store, runId, [titleChange("C", "丙记录")], ["C"]);
      const statusOf = (id: string | undefined) => queue(asUser(store)).find((item) => item.proposal_id === id)?.status;
      expect(statusOf(base.proposals[0])).toBe("待处理");
      expect(statusOf(continued.proposals[0])).toBe("需先接受依赖");
      // 被依赖的排在前面
      const order = queue(asUser(store)).map((item) => item.proposal_id);
      expect(order.indexOf(base.proposals[0] ?? "")).toBeLessThan(order.indexOf(continued.proposals[0] ?? ""));
      // 接受前者之后，后者变成待处理（前者带进来的修改不算“被改过”）
      expect(decide(asUser(store), base.proposals[0] ?? "", "接受").ok).toBe(true);
      expect(statusOf(base.proposals[0])).toBe("已接受");
      expect(statusOf(continued.proposals[0])).toBe("待处理");
      // 提出之后目标被别人改了 → 需重新检查，不能接受
      store.appendEvents([{ type: "content_revised", actor: AUTHOR, at: AT, payload: { record_id: "C", aspect: "detail", value: "丙被直接改了。" } }]);
      expect(statusOf(other.proposals[0])).toBe("需重新检查");
      expect(decide(asUser(store), other.proposals[0] ?? "", "接受").errors.map((item) => item.code)).toEqual(["REVIEW_STALE"]);
      // 依赖被拒 → 失效
      const third = propose(store, runId, [titleChange("A1", "丁记录")], ["A1"]);
      expect(third.errors).toEqual([]);
      const fourth = propose(store, runId, [{ ...titleChange("A1", "丁的记录"), overlap: { pending_id: third.proposals[0] ?? "", mode: "继续" } }], ["A1"]);
      expect(decide(asUser(store), third.proposals[0] ?? "", "拒绝").ok).toBe(true);
      expect(statusOf(third.proposals[0])).toBe("已拒绝");
      expect(statusOf(fourth.proposals[0])).toBe("已失效（依赖被拒）");
    } finally {
      cleanup();
    }
  });
});

describe("T-55b 信息无损的简介改写可以整批接受", () => {
  test("被删的字在正文里还查得到 → 快速通道接受；查不到的留着逐条看", () => {
    const { store, cleanup } = setup();
    try {
      // 先把 B 的“这是在做什么”改成含正文原句的样子，再让复核把它删回去
      const seeded = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), {
        token: tokenFor(store, ["B"]),
        ops: [{ op: "revise", target: "B", aspect: "purpose", value: "乙的详细内容补充甲" }],
      });
      expect(seeded.ok).toBe(true);
      const runId = runReview(store);
      const proposed = propose(store, runId, [
        { op: { op: "revise", target: "B", aspect: "purpose", value: "补充甲" }, summary: "简介只留补充说明", reason: "被删的那句正文里有", cites: [{ source: "s1", quote: "苹果香蕉都好吃" }] },
        { op: { op: "revise", target: "C", aspect: "purpose", value: "记录丙" }, summary: "简介缩短", reason: "更短", cites: [{ source: "s1", quote: "苹果香蕉都好吃" }] },
      ], ["B", "C"]);
      expect(proposed.errors).toEqual([]);
      const views = queue(asUser(store));
      const lossless = views.find((view) => view.proposal_id === proposed.proposals[0]);
      const kept = views.find((view) => view.proposal_id === proposed.proposals[1]);
      expect(lossless?.lossless).toBe(true);
      expect(kept?.lossless).toBe(false);
      expect(acceptLossless(asUser(store), lossless?.group ?? "", [kept?.proposal_id]).ok).toBe(false);
      expect(queue(asUser(store)).filter((view) => view.status === "已接受")).toHaveLength(0);
      const result = acceptLossless(asUser(store), lossless?.group ?? "", [lossless?.proposal_id]);
      expect(result.errors).toEqual([]);
      expect(queue(asUser(store)).find((view) => view.proposal_id === proposed.proposals[0])?.status).toBe("已接受");
      expect(queue(asUser(store)).find((view) => view.proposal_id === proposed.proposals[1])?.status).toBe("待处理");
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["purpose"]).toBe("补充甲");
      expect(getRow(store, "d_p1_records", { record_id: "C" })?.["purpose"]).toBe("记录丙的目的");
    } finally {
      cleanup();
    }
  });
});

describe("T-55 决定（G12–G17）", () => {
  test("依赖没接受不能接受；整组接受只对位置变动组；修改后接受作者是你，之后受 D3 保护", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const base = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const continued = propose(store, runId, [{ ...titleChange("B", "乙的记录"), overlap: { pending_id: base.proposals[0] ?? "", mode: "继续" } }], ["B"]);
      expect(decide(asUser(store), continued.proposals[0] ?? "", "接受").errors.map((item) => item.code)).toEqual(["DEP_NOT_ACCEPTED"]);
      expect(acceptGroup(asUser(store), "文字润色").errors.map((item) => item.code)).toEqual(["GROUP_NOT_CLEAN"]);
      const moves = propose(store, runId, [
        { op: { op: "move", target: "C", parent: "B" }, summary: "把丙挪到乙下面", reason: "丙是乙的细节", cites: [{ source: "s1", quote: "今天天气不错" }] },
        { op: { op: "move", target: "A1", parent: "B" }, summary: "把丁挪到乙下面", reason: "同上", cites: [{ source: "s1", quote: "苹果也可以做成派" }] },
      ], ["C", "B", "A1"]);
      expect(moves.errors).toEqual([]);
      expect(queue(asUser(store)).filter((item) => item.group === "位置变动").length).toBe(2);
      expect(queue(asUser(store)).find(item => item.proposal_id === moves.proposals[0]))
        .toMatchObject({ before: "根记录 (R)", after: "记录乙 (B)", check: null });
      for (const stale of [moves.proposals.slice(0, 1), [...moves.proposals].reverse(), null, "bad"]) {
        expect(acceptGroup(asUser(store), "位置变动", stale).errors.map((item) => item.code)).toEqual(["GROUP_NOT_CLEAN"]);
        expect(getRow(store, "d_p1_records", { record_id: "C" })?.["parent_id"]).toBe("R");
      }
      const group = acceptGroup(asUser(store), "位置变动", moves.proposals);
      expect(group.errors).toEqual([]);
      expect(getRow(store, "d_p1_records", { record_id: "C" })?.["parent_id"]).toBe("B");
      expect(getRow(store, "d_p1_records", { record_id: "A1" })?.["parent_id"]).toBe("B");
      // 修改后接受
      expect(decide(asUser(store), base.proposals[0] ?? "", "修改后接受", { editedValue: "乙号记录" }).ok).toBe(true);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["title"]).toBe("乙号记录");
      expect(getRow(store, "d_p3_authors", { record_id: "B", aspect: "title" })?.["author"]).toBe("user");
      const later = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), { token: tokenFor(store, ["B"]), ops: [{ op: "revise", target: "B", aspect: "purpose", value: "Agent 想改的目的" }] });
      expect(later.ok).toBe(false);
      if (!later.ok) expect(later.questions.map((question) => question.code)).toEqual(["ASK_USER_EDITED"]);
    } finally {
      cleanup();
    }
  });

  test("接受时按当前库重新检查：库已经变了、改动不再合法，就不接受", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const move = propose(store, runId, [{ op: { op: "move", target: "B", parent: "A1" }, summary: "把乙挪到甲一下面", reason: "测试", cites: [{ source: "s1", quote: "今天天气不错" }] }], ["B", "A1"]);
      expect(move.errors).toEqual([]);
      // A1 挪到 B 下面之后，“B 挪到 A1 下面”会成环
      store.appendEvents([{ type: "record_moved", actor: AUTHOR, at: AT, payload: { record_id: "A1", new_parent_id: "B" } }]);
      const result = decide(asUser(store), move.proposals[0] ?? "", "接受");
      expect(result.ok).toBe(false);
      expect(result.errors.map((item) => item.code)).toEqual(["CYCLE"]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["parent_id"]).toBe("R");
    } finally {
      cleanup();
    }
  });

  test("矛盾项三选一：保留一条（另一条被取代、子节点移过去）、两条都对（等同拒绝）", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const contradiction = (from: string, to: string): ProposalInput => ({
        op: { op: "relate", type: "矛盾", from, to, reason: "说法冲突", cite: { source: "s2", quote: "冷启动没有测" } },
        summary: `${from} 与 ${to} 矛盾`,
        reason: "说法冲突",
        cites: [{ source: "s2", quote: "冷启动没有测" }],
      });
      const first = propose(store, runId, [contradiction("A", "B")], ["A", "B"]);
      expect(first.errors).toEqual([]);
      expect(queue(asUser(store)).find((item) => item.proposal_id === first.proposals[0])?.choice).toEqual({ a: "A", b: "B" });
      expect(decide(asUser(store), first.proposals[0] ?? "", "二选一", { keptRecord: "B" }).errors).toEqual([]);
      expect(getRow(store, "d_p6_valid", { record_id: "A" })?.["valid"]).toBe(0);
      expect(getRow(store, "d_p1_records", { record_id: "A1" })?.["parent_id"]).toBe("B");
      const second = propose(store, runId, [contradiction("B", "C")], ["B", "C"]);
      expect(decide(asUser(store), second.proposals[0] ?? "", "二选一", { notContradiction: true }).ok).toBe(true);
      expect(queue(asUser(store)).find((item) => item.proposal_id === second.proposals[0])?.status).toBe("已拒绝");
      expect(propose(store, runId, [contradiction("B", "C")], ["B", "C"]).errors.map((item) => item.code)).toEqual(["REJECTED_BEFORE"]);
    } finally {
      cleanup();
    }
  });
});

/** 派生表里存的是事件序号的列（重放时序号会重新编，要换回原序号再比）。 */
const SEQ_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  d_p4_children: ["added_seq"],
  d_p7_relations: ["added_seq"],
  d_s4_review_todo: ["last_checked_seq", "last_judged_seq"],
  d_s6_activity: ["last_seq"],
  d_s6_tree_activity: ["last_seq"],
};

/** 不含作废事件的日志，从空库重放出来的派生表（T-56 的裁判）。 */
function replayWithoutVoided(store: Store): Record<string, unknown> {
  const { store: fresh, cleanup } = openTempStore();
  try {
    const voided = store.voidedSeqs();
    const sources = new Map(store.readSources().map((source) => [source.source_id, source.text]));
    const events = store.readEvents().filter((event) => !voided.has(event.seq));
    const original = new Map<number, number>();
    for (const event of events) {
      const payload = event.type === "source_captured" ? { ...event.payload, text: sources.get(String(event.payload["source_id"])) ?? "" } : event.payload;
      const [seq] = fresh.appendEvents([{ type: event.type, actor: event.actor, at: event.at, payload, via: event.via } as unknown as NewEvent]);
      if (seq !== undefined) original.set(seq, event.seq);
    }
    return derivedOnly(fresh.dumpTables(), original);
  } finally {
    cleanup();
  }
}

function derivedOnly(tables: Record<string, readonly Record<string, unknown>[]>, seqMap?: ReadonlyMap<number, number>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, rows] of Object.entries(tables)) {
    if (!name.startsWith("d_p") && !name.startsWith("d_s")) continue;
    result[name] = rows
      .map((row) => {
        const sorted: Record<string, unknown> = {};
        for (const key of Object.keys(row).sort()) {
          if (key === "evidence_parent") continue;
          const value = row[key];
          sorted[key] = seqMap !== undefined && (SEQ_COLUMNS[name] ?? []).includes(key) && typeof value === "number" ? (seqMap.get(value) ?? value) : value;
        }
        return JSON.stringify(sorted);
      })
      .sort();
  }
  return result;
}

describe("T-56 回滚（G18）", () => {
  test("撤回后的状态 = 去掉那几条事件后从头重放的状态", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const proposal = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const accepted = decide(asUser(store), proposal.proposals[0] ?? "", "接受");
      expect(accepted.ok).toBe(true);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["title"]).toBe("乙记录");
      const undone = undo(asUser(store), accepted.decision_id ?? "");
      expect(undone.errors).toEqual([]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["title"]).toBe("记录乙");
      expect(derivedOnly(store.dumpTables())).toEqual(replayWithoutVoided(store));
      // 撤回后改动回到待处理
      expect(queue(asUser(store)).find((item) => item.proposal_id === proposal.proposals[0])?.status).toBe("待处理");
    } finally {
      cleanup();
    }
  });

  test("撤回拒绝：依赖它而失效的改动恢复", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const base = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const continued = propose(store, runId, [{ ...titleChange("B", "乙的记录"), overlap: { pending_id: base.proposals[0] ?? "", mode: "继续" } }], ["B"]);
      const rejected = decide(asUser(store), base.proposals[0] ?? "", "拒绝");
      expect(queue(asUser(store)).find((item) => item.proposal_id === continued.proposals[0])?.status).toBe("已失效（依赖被拒）");
      expect(undo(asUser(store), rejected.decision_id ?? "").ok).toBe(true);
      expect(queue(asUser(store)).find((item) => item.proposal_id === continued.proposals[0])?.status).toBe("需先接受依赖");
    } finally {
      cleanup();
    }
  });
});

describe("T-57 回滚闭包（G18、P2）", () => {
  test("之后有写入建立在它上面：不能单独撤回，列出清单；清单对上才执行，一起作废", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      const proposal = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const accepted = decide(asUser(store), proposal.proposals[0] ?? "", "接受");
      // Agent 读了改后的 B，在它下面新建了一条
      const later = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), { token: tokenFor(store, ["B"]), ops: [{ op: "create", parent: "B", title: "乙下面的新记录", purpose: "补一条", key_points: [{ text: "新结论" }], detail: "新的详细内容。" }] });
      expect(later.ok).toBe(true);
      const blocked = undo(asUser(store), accepted.decision_id ?? "");
      expect(blocked.errors.map((item) => item.code)).toEqual(["UNDO_BLOCKED"]);
      expect(blocked.closure?.map((item) => item.kind)).toEqual(["Agent 的写入"]);
      const wrong = undo(asUser(store), accepted.decision_id ?? "", [1]);
      expect(wrong.errors.map((item) => item.code)).toEqual(["UNDO_BLOCKED"]);
      const done = undo(asUser(store), accepted.decision_id ?? "", blocked.closure_seqs ?? []);
      expect(done.errors).toEqual([]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["title"]).toBe("记录乙");
      const createdId = later.ok ? Object.values(later.created)[0] ?? "" : "";
      expect(getRow(store, "d_p1_records", { record_id: createdId })).toBeNull();
      expect(derivedOnly(store.dumpTables())).toEqual(replayWithoutVoided(store));
    } finally {
      cleanup();
    }
  });

  test("闭包 = 按定义算出的可达集；去掉 U ∪ 闭包后剩下的每条写入在重放时仍然合法（小日志暴力验证）", () => {
    for (let round = 0; round < 25; round += 1) {
      const { store, cleanup } = setup();
      try {
        const runId = runReview(store);
        const proposal = propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
        const accepted = decide(asUser(store), proposal.proposals[0] ?? "", "接受");
        // 之后随机做几次写入：有的读 B，有的不读
        const targets = ["A", "B", "C", "A1"];
        for (let step = 0; step < 4; step += 1) {
          const target = targets[(round * 7 + step * 3) % targets.length] ?? "C";
          const result = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), { token: tokenFor(store, [target]), ops: [{ op: "revise", target, aspect: "detail", value: `第 ${round}-${step} 次改的详细内容。` }] });
          expect(result.ok).toBe(true);
        }
        const blocked = undo(asUser(store), accepted.decision_id ?? "");
        const closure = blocked.ok ? [] : [...(blocked.closure_seqs ?? [])];
        // 裁判：逐对比较读写集，从 U 的写集出发反复扩展
        const rows = store.db.query("SELECT seq, reads, writes FROM rwsets ORDER BY seq").all() as Array<{ seq: number; reads: string; writes: string }>;
        const acceptedSeqs = new Set(store.readEvents().filter((event) => event.via === proposal.proposals[0]).map((event) => event.seq));
        const written = new Set<string>();
        for (const row of rows) if (acceptedSeqs.has(row.seq)) for (const key of JSON.parse(row.writes) as string[]) written.add(key);
        const expected: number[] = [];
        let changed = true;
        while (changed) {
          changed = false;
          for (const row of rows) {
            if (acceptedSeqs.has(row.seq) || expected.includes(row.seq)) continue;
            const reads = JSON.parse(row.reads) as string[];
            const writes = JSON.parse(row.writes) as string[];
            if (reads.some((key) => written.has(key)) || writes.some((key) => written.has(key))) {
              expected.push(row.seq);
              for (const key of writes) written.add(key);
              changed = true;
            }
          }
        }
        expected.sort((left, right) => left - right);
        expect(closure).toEqual(expected);
        const done = undo(asUser(store), accepted.decision_id ?? "", closure);
        expect(done.errors).toEqual([]);
        // 剩下的写入在“去掉 U ∪ 闭包”的日志上重放：每条都还能通过写入检查（这里用重放不报错 + 与派生表一致来验证）
        expect(derivedOnly(store.dumpTables())).toEqual(replayWithoutVoided(store));
        void asStoredEvents;
      } finally {
        cleanup();
      }
    }
  });
});

describe("T-58 复核时间线（R13）", () => {
  test("每次复核一行：是否结束、已查/应查、提出几处、待处理几处", () => {
    const { store, cleanup } = setup();
    try {
      const runId = runReview(store);
      propose(store, runId, [titleChange("B", "乙记录")], ["B"]);
      const first = block(next(asAgent(store), runId, 100_000));
      submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: first.block.map(judgmentFor) });
      const rows = timeline(asUser(store));
      expect(rows.length).toBe(1);
      expect(rows[0]).toMatchObject({ run_id: runId, finished: false, checked: 5, total: 5, proposals: 1, pending: 1 });
      expect(finish(asAgent(store), runId).ok).toBe(true);
      expect(timeline(asUser(store))[0]?.finished).toBe(true);
      void go;
    } finally {
      cleanup();
    }
  });
});

describe("T-59 复核目标（F13、F14）", () => {
  /** 另一棵树，里面有一条和“实验记录”很像的记录（给“好读成体系”找疑似重复）。 */
  const otherTree: NewEvent[] = [
    { type: "record_created", actor: AUTHOR, at: AT, payload: { record_id: "R2", title: "另一个课题", purpose: "另一个课题的目的", key_points: [{ kp_id: "k1", text: "另一个结论" }], detail: "", parent_id: null, source_ids: [], root_state: { goal: "目标", progress: "进展", basis: [] } } },
    { type: "record_created", actor: AUTHOR, at: AT, payload: { record_id: "X", title: "实验记录", purpose: "实验记录的目的", key_points: [{ kp_id: "k1", text: "实验又跑了一遍" }], detail: "", parent_id: "R2", source_ids: [] } },
  ];

  function started(store: Store, goals: Array<"可信" | "好找" | "好读成体系">): string {
    const result = start(asAgent(store, REVIEWER), "全库", goals);
    if (!result.ok || result.run === undefined) throw new Error("复核没开起来");
    return result.run.run_id;
  }

  test("好找：块里不带原文、带写法提醒；只交 seen；只能改文字，不附引文也行", () => {
    const { store, cleanup } = setup();
    try {
      const runId = started(store, ["好找"]);
      const first = block(next(asAgent(store, REVIEWER), runId, 100_000));
      expect(first.goal).toBe("好找");
      expect(first.block.every((record) => record.sources.length === 0)).toBe(true);
      expect(Object.keys(first.advice ?? {})).toContain("R");
      const ids = first.block.map((record) => record.record_id);
      // 交判断、提移动：都不是这个目标的事
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], judgments: [judgmentFor(first.block[0]!)] }).errors.map((item) => item.code)).toEqual(["FORMAT_INVALID"]);
      const move: ProposalInput = { op: { op: "move", target: "B", parent: "A" }, summary: "把乙挪到实验下", reason: "同一类", cites: [] };
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], seen: ids, proposals: [move] }).errors.map((item) => item.code)).toEqual(["REVIEW_OP_NOT_IN_GOAL"]);
      const rename: ProposalInput = { op: { op: "revise", target: "B", aspect: "title", value: "记录乙：乙的结论" }, summary: "把标题改成“记录乙：乙的结论”", reason: "标题写出结论方向，好搜", cites: [] };
      const ok = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], seen: ids, proposals: [rename] });
      expect(ok.errors).toEqual([]);
      expect(ok.proposals.length).toBe(1);
      expect(queue(asUser(store)).find((view) => view.proposal_id === ok.proposals[0])?.goal).toBe("好找");
      expect(status(asAgent(store), runId).goals[0]).toMatchObject({ goal: "好找", checked: ids.length });
    } finally {
      cleanup();
    }
  });

  test("好读成体系：一次一棵树的提纲，列出别的树里可能重复的；能提移动，不能改文字", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents(otherTree);
      const runId = started(store, ["好读成体系"]);
      const first = block(next(asAgent(store, REVIEWER), runId, 100_000));
      expect(first.goal).toBe("好读成体系");
      expect(first.outline?.map((node) => node.record_id)).toEqual(["R", "A", "A1", "B", "C"]);
      expect(first.similar?.some((item) => item.record_id === "A" && item.like === "X")).toBe(true);
      const rename: ProposalInput = { op: { op: "revise", target: "B", aspect: "title", value: "新标题" }, summary: "把标题改成“新标题”", reason: "好看", cites: [] };
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], seen: ["R"], proposals: [rename] }).errors.map((item) => item.code)).toEqual(["REVIEW_OP_NOT_IN_GOAL"]);
      const move: ProposalInput = { op: { op: "move", target: "B", parent: "A" }, summary: "把乙挪到实验下", reason: "乙是实验的一部分", cites: [] };
      const ok = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], seen: ["R"], proposals: [move] });
      expect(ok.errors).toEqual([]);
      // 下一块是另一棵树
      expect(block(next(asAgent(store, REVIEWER), runId, 100_000)).outline?.[0]?.record_id).toBe("R2");
    } finally {
      cleanup();
    }
  });

  test("三个目标按 可信 → 好找 → 好读成体系 的顺序做，全部做完才能结束", () => {
    const { store, cleanup } = setup();
    try {
      const runId = started(store, ["好读成体系", "可信", "好找"]);
      expect(goalsOf(store.state, runId)).toEqual(["可信", "好找", "好读成体系"]);
      expect(block(next(asAgent(store, REVIEWER), runId, 100_000)).goal).toBe("可信");
      expect(status(asAgent(store), runId).goals.map((item) => item.goal)).toEqual(["可信", "好找", "好读成体系"]);
      expect(finish(asAgent(store), runId).ok).toBe(false);
    } finally {
      cleanup();
    }
  });

  test("看过跨轮有效：暂停后开新一轮不用重看；之后被改过的才要重看", () => {
    const { store, cleanup } = setup();
    try {
      const runId = started(store, ["好找"]);
      const first = block(next(asAgent(store, REVIEWER), runId, 100_000));
      const ids = first.block.map((record) => record.record_id);
      expect(submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [first.token], seen: ids }).errors).toEqual([]);
      expect(pause(asAgent(store), runId).ok).toBe(true);
      // 改一条记录的标题
      store.appendEvents([{ type: "content_revised", actor: AUTHOR, at: AT, payload: { record_id: "B", aspect: "title", value: "记录乙（改过）" } }]);
      const again = started(store, ["好找"]);
      expect(status(asAgent(store), again).goals[0]?.remaining).toEqual(["B"]);
    } finally {
      cleanup();
    }
  });

  test("旧的复核没写目标：按“可信”", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([{ type: "run_started", actor: REVIEWER, at: AT, payload: { run_id: "run_old", scope: "全库", base_seq: 0 } }]);
      expect(goalsOf(store.state, "run_old")).toEqual(["可信"]);
    } finally {
      cleanup();
    }
  });
});

describe("T-59b 风险分层自动生效与撤回", () => {
  test("好读成体系：普通 move 与相关关系自动生效、不污染用户意见、不令本树重回未查；create/supersede/D4/D6 留队列", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([
        { type: "record_created", actor: AUTHOR, at: AT, payload: { record_id: "R2", title: "另一棵树", purpose: "另一棵树的目的", key_points: [{ kp_id: "k1", text: "另一条" }], detail: "详情", parent_id: null, source_ids: [], root_state: { goal: "目标二", progress: "进展二", basis: [] } } },
        { type: "decision_marked", actor: AUTHOR, at: AT, payload: { record_id: "C" } },
      ]);
      const started = start(asAgent(store, REVIEWER), ["R"], ["好读成体系"]);
      expect(started.ok).toBe(true);
      const runId = started.run!.run_id;
      const first = block(next(asAgent(store, REVIEWER), runId, 100_000));
      const res = submit(asAgent(store, REVIEWER), {
        run_id: runId,
        tokens: [first.token],
        seen: ["R"],
        proposals: [
          { op: { op: "move", target: "B", parent: "A" }, summary: "把乙挪到甲下", reason: "归类", cites: [] },
          { op: { op: "relate", type: "相关", from: "A1", to: "C", reason: "互补" }, summary: "关联丁与丙", reason: "主题相近", cites: [] },
          { op: { op: "move", target: "C", parent: "A" }, summary: "挪动用户决定", reason: "归类", cites: [] },
          { op: { op: "move", target: "R", parent: "R2" }, summary: "把根并入另一棵树", reason: "合并树", cites: [] },
          { op: { op: "create", parent: "R", title: "新归类节点", purpose: "放一组实验结果", key_points: [{ text: "概括" }], detail: "内容" }, summary: "新建节点", reason: "补节点", cites: [] },
        ],
      });
      expect(res.errors).toEqual([]);
      expect(res.proposals.length).toBe(5);
      // 只有 B 移动与 A1-C 相关自动生效；C(你的决定)、R(D6 移动根)、create(含义变动)留队列
      expect(res.auto_applied).toEqual([res.proposals[0]!, res.proposals[1]!]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["parent_id"]).toBe("A");
      expect(getRow(store, "d_p1_records", { record_id: "C" })?.["parent_id"]).toBe("R");
      expect(getRow(store, "d_p1_records", { record_id: "R" })?.["parent_id"]).toBeNull();
      expect(comments(asUser(store))).toEqual([]);
      // seen 在自动生效之后写，当前树保持已查完
      expect(status(asAgent(store, REVIEWER), runId).goals[0]?.remaining).toEqual([]);

      const views = queue(asUser(store));
      expect(views.find((view) => view.proposal_id === res.proposals[0])?.autoApplied).toBe(true);
      expect(views.find((view) => view.proposal_id === res.proposals[2])?.status).toBe("待处理");
      expect(views.find((view) => view.proposal_id === res.proposals[3])?.status).toBe("待处理");
      expect(views.find((view) => view.proposal_id === res.proposals[4])?.status).toBe("待处理");
      expect(timeline(asUser(store))[0]?.auto_applied).toBe(2);
    } finally {
      cleanup();
    }
  });

  test("好找：安全信息无损简介改写与纯正文分节排版自动生效；普通实词替换或新增未见数字留队列", () => {
    const { store, cleanup } = setup();
    try {
      const seeded = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), {
        token: tokenFor(store, ["B", "C", "A1"]),
        ops: [
          { op: "revise", target: "B", aspect: "purpose", value: "乙的详细内容补充甲" },
          { op: "revise", target: "C", aspect: "detail", value: "第一句说明配置。\n第二句说明验证。" },
          { op: "revise", target: "A1", aspect: "key:k1", value: "实验成功完成" },
        ],
      });
      expect(seeded.ok).toBe(true);

      const started = start(asAgent(store, REVIEWER), "全库", ["好找"]);
      expect(started.ok).toBe(true);
      const runId = started.run!.run_id;
      const first = block(next(asAgent(store, REVIEWER), runId, 100_000));
      const res = submit(asAgent(store, REVIEWER), {
        run_id: runId,
        tokens: [first.token],
        seen: first.block.map((record) => record.record_id),
        proposals: [
          { op: { op: "revise", target: "B", aspect: "purpose", value: "补充甲" }, summary: "删掉正文已有词", reason: "简介更精简", cites: [] },
          {
            op: { op: "revise", target: "C", aspect: "detail", value: "配置：\n第一句说明配置。\n\n验证：\n第二句说明验证。" },
            summary: "正文加空行与小标题分节",
            reason: "方便按节读取",
            cites: [],
            sentence_map: [{ old: [], new: [1] }, { old: [1], new: [2] }, { old: [], new: [3] }, { old: [2], new: [4] }],
          },
          { op: { op: "revise", target: "A1", aspect: "key:k1", value: "实验失败结束" }, summary: "改写结果词", reason: "措辞调整", cites: [] },
          { op: { op: "revise", target: "A", aspect: "purpose", value: "实验 99 次的记录" }, summary: "数字改成 99", reason: "补数字", cites: [] },
        ],
      });
      expect(res.errors).toEqual([]);
      expect(res.auto_applied).toEqual([res.proposals[0]!, res.proposals[1]!]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["purpose"]).toBe("补充甲");
      expect(getRow(store, "d_p1_records", { record_id: "C" })?.["detail"]).toContain("配置：\n");
      expect(queue(asUser(store)).find((view) => view.proposal_id === res.proposals[2])?.status).toBe("待处理");
      expect(queue(asUser(store)).find((view) => view.proposal_id === res.proposals[3])?.status).toBe("待处理");
    } finally {
      cleanup();
    }
  });

  test("可信目标与 review_auto_apply=off 绝不自动生效；自动生效可按 G18 完整撤回（含闭包）", () => {
    const { store, cleanup } = setup();
    try {
      // 1. 可信目标绝不自动生效
      const credRun = runReview(store);
      const credMove = propose(store, credRun, [{ op: { op: "move", target: "B", parent: "A" }, summary: "可信里挪动乙", reason: "位置", cites: [{ source: "s1", quote: "今天天气不错" }] }], ["B", "A"]);
      expect(credMove.errors).toEqual([]);
      expect(credMove.auto_applied).toEqual([]);
      expect(getRow(store, "d_p1_records", { record_id: "B" })?.["parent_id"]).toBe("R");
      expect(pause(asAgent(store, REVIEWER), credRun).ok).toBe(true);

      // 2. review_auto_apply = off 不自动生效（使用 C 避免与 B 重复，且不交 seen 以免本轮直接结束）
      store.ledger.setSetting("review_auto_apply", "off");
      const offStarted = start(asAgent(store, REVIEWER), ["R"], ["好读成体系"]);
      const offRunId = offStarted.run!.run_id;
      const offBlock = block(next(asAgent(store, REVIEWER), offRunId, 100_000));
      const offRes = submit(asAgent(store, REVIEWER), {
        run_id: offRunId,
        tokens: [offBlock.token],
        proposals: [{ op: { op: "move", target: "C", parent: "A" }, summary: "关掉自动时挪动丙", reason: "归类", cites: [] }],
      });
      expect(offRes.errors).toEqual([]);
      expect(offRes.auto_applied).toEqual([]);
      expect(getRow(store, "d_p1_records", { record_id: "C" })?.["parent_id"]).toBe("R");
      expect(pause(asAgent(store, REVIEWER), offRunId).ok).toBe(true);

      // 3. 开启自动生效后撤回（使用 A1，含后续依赖写入触发 UNDO_BLOCKED 闭包确认）
      store.ledger.setSetting("review_auto_apply", "on");
      const onStarted = start(asAgent(store, REVIEWER), ["R"], ["好读成体系"]);
      const onRunId = onStarted.run!.run_id;
      const onBlock = block(next(asAgent(store, REVIEWER), onRunId, 100_000));
      const onRes = submit(asAgent(store, REVIEWER), {
        run_id: onRunId,
        tokens: [onBlock.token],
        seen: ["R"],
        proposals: [{ op: { op: "move", target: "A1", parent: "B" }, summary: "自动挪动丁到乙下", reason: "归类", cites: [] }],
      });
      expect(onRes.errors).toEqual([]);
      expect(onRes.proposals).toHaveLength(1);
      expect(onRes.auto_applied).toEqual([onRes.proposals[0]!]);
      expect(getRow(store, "d_p1_records", { record_id: "A1" })?.["parent_id"]).toBe("B");

      const later = commit(ctxOf(store, { entry: "cli", actor: AUTHOR, at: AT }), {
        token: tokenFor(store, ["A1"]),
        ops: [{ op: "revise", target: "A1", aspect: "detail", value: "在自动移动之后修改了丁。" }],
      });
      expect(later.ok).toBe(true);

      const dec = decisionOf(loadQueue(store.state), onRes.proposals[0]!);
      expect(dec?.auto).toBe(true);
      const blocked = undo(asUser(store), dec!.decision_id);
      expect(blocked.ok).toBe(false);
      expect(blocked.errors.map((err) => err.code)).toEqual(["UNDO_BLOCKED"]);
      const done = undo(asUser(store), dec!.decision_id, blocked.closure_seqs ?? []);
      expect(done.ok).toBe(true);
      expect(getRow(store, "d_p1_records", { record_id: "A1" })?.["parent_id"]).toBe("A");
      expect(getRow(store, "d_p1_records", { record_id: "A1" })?.["detail"]).toBe("丁的详细内容。");
    } finally {
      cleanup();
    }
  });
});

describe("复核批处理与跨轮时间线", () => {
  const move = (target: string, parent: string): ProposalInput => ({
    op: { op: "move", target, parent }, summary: "调整位置", reason: "按课题归类", cites: [{ source: "s1", quote: "今天天气不错" }],
  });

  test("同批先接受被依赖项，后一项读到其决定且允许其带来的位置变化", () => {
    const { store, cleanup } = setup();
    try {
      const run = runReview(store);
      const first = propose(store, run, [move("A1", "B")], ["A1", "B"]).proposals[0]!;
      const second = propose(store, run, [{ ...move("A1", "C"), overlap: { mode: "继续", pending_id: first } }], ["A1", "C"]).proposals[0]!;
      expect(queue(asUser(store)).map(v => v.status)).toEqual(["待处理", "需先接受依赖"]);
      expect(acceptGroup(asUser(store), "位置变动", [first, second]).ok).toBe(true);
      expect(store.state.records.get("A1")?.parent).toBe("C");
      expect(queue(asUser(store)).map(v => v.status)).toEqual(["已接受", "已接受"]);
      expect(store.verify().ok).toBe(true);
    } finally { cleanup(); }
  });

  test("第二次移动因前一次移动而成环时，整组决定、记录、事件一起回滚", () => {
    const { store, cleanup } = setup();
    try {
      const run = runReview(store);
      expect(propose(store, run, [move("C", "B")], ["C", "B"]).ok).toBe(true);
      expect(propose(store, run, [move("B", "C")], ["B", "C"]).ok).toBe(true);
      const before = store.eventCount();
      const user = asUser(store);
      expect(acceptGroup(user, "位置变动").errors[0]?.code).toBe("GROUP_NOT_CLEAN");
      expect(store.eventCount()).toBe(before);
      expect(store.state.records.get("C")?.parent).toBe("R");
      expect(queue(user).map(v => v.status)).toEqual(["待处理", "待处理"]);
      expect(store.verify().ok).toBe(true);
    } finally { cleanup(); }
  });

  test("同范围不同目标、不同子树和暂停状态分别计数，修改后重新计算", () => {
    const { store, cleanup } = setup();
    try {
      const agent = asAgent(store, REVIEWER);
      const check = () => {
        for (const row of timeline(asUser(store))) {
          const live = status(agent, row.run_id);
          expect(row).toMatchObject({
            total: live.total, checked: live.checked, finished: live.finished,
            goals: live.goals.map(({ goal, checked, total }) => ({ goal, checked, total })),
          });
        }
      };
      const first = start(agent, ["A"], ["可信", "好找"]).run!.run_id;
      expect(pause(agent, first).ok).toBe(true);
      const second = start(agent, ["B"], ["好读成体系"]).run!.run_id;
      expect(pause(agent, second).ok).toBe(true);
      const third = start(agent, ["A"], ["好读成体系"]).run!.run_id;
      expect(submit(agent, { run_id: third, tokens: [tokenFor(store, ["A"])], seen: ["A"] }).ok).toBe(true);
      expect(timeline(asUser(store))[0]?.checked).toBe(1);
      check();
      store.appendEvents([{ type: "content_revised", actor: AUTHOR, at: AT, payload: { record_id: "A1", aspect: "detail", value: "新进度" } }]);
      expect(timeline(asUser(store))[0]?.checked).toBe(0);
      const seq = store.state.seq;
      expect(pause(agent, third).ok).toBe(true);
      expect(store.state.seq).toBe(seq);
      expect(timeline(asUser(store)).map(row => row.finished)).toEqual([true, true, true]);
      check();
    } finally { cleanup(); }
  });
});
