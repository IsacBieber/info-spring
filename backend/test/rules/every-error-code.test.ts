/**
 * J7 / T-30：每个错误码都被触发过，且触发条件恰好是表里写的那条。
 *
 * 每个码一个“只违反这一条”的用例：从合法的基线出发只破坏一个前提，断言
 * - 返回的码恰好是它（可以重复出现，但不能混进别的码）；
 * - 库没有任何变化（事件数、全部派生表都一样）；
 * - 每条错误都带非空的原因和下一步（H7；只在网页上出现的 4 个码，下一步由页面显示，允许为空）。
 * T-60 另查：这里的用例覆盖了规则总表附录里的每一个码。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { ProposalInput } from "../../../shared/schema/requests";
import { ERRORS } from "../../../shared/schema/errors";
import { McpConnection } from "../../src/server/mcp";
import { dispatch } from "../../src/server/dispatch";
import { acceptGroup, decide, undo } from "../../src/ops/queue";
import { finish, next, start, submit, type BlockResult } from "../../src/ops/review";
import type { Library as Store } from "../../src/engine/library";
import { commit } from "../../src/ops/write";
import { asAgent, asUser, ctxOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T08:00:00+08:00";
const WRITER = "agent:writer#w1";
const REVIEWER = "agent:reviewer";
const SOURCE = "苹果香蕉都好吃。今天天气不错。苹果也可以做成派。";
const NEW_SOURCE = "新的会议记录。会上说苹果很甜。";
const WEB_CODES = new Set(["REVIEW_STALE", "DEP_NOT_ACCEPTED", "GROUP_NOT_CLEAN", "UNDO_BLOCKED"]);

function record(id: string, parent: string | null, extra: Record<string, unknown> = {}): NewEvent {
  return {
    type: "record_created",
    actor: WRITER,
    at: AT,
    payload: { record_id: id, title: `记录${id}`, purpose: `${id}的目的`, key_points: [{ kp_id: "k1", text: `${id}的结论` }], detail: `${id}的详细内容。`, parent_id: parent, source_ids: [], ...extra } as never,
  };
}

function baseline(): NewEvent[] {
  return [
    { type: "source_captured", actor: WRITER, at: AT, payload: { source_id: "s1", kind: "会话", locator: "会话", text: SOURCE, previous_source_id: null } },
    record("R", null, { root_state: { goal: "目标", progress: "进展", basis: [] } }),
    record("A", "R", { key_points: [{ kp_id: "k1", text: "苹果好吃", cite: { source_id: "s1", quote: "苹果香蕉都好吃" } }], source_ids: ["s1"] }),
    record("A1", "A"),
    record("B", "R"),
  ];
}

interface Env {
  readonly store: Store;
}

async function withStore<T>(extra: NewEvent[], body: (env: Env) => Promise<T>): Promise<T> {
  const { store, cleanup } = openTempStore();
  try {
    store.appendEvents([...baseline(), ...extra]);
    return await body({ store });
  } finally {
    cleanup();
  }
}

function token(store: Store, ids: readonly string[]): string {
  return store.issueToken(ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })), AT);
}

/** 一条合法的新建（基线上能直接写进去）。 */
function validCreate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    op: "create",
    as: "$r1",
    parent: "R",
    title: "新记录",
    purpose: "这是新记录的目的",
    key_points: [{ text: "苹果很甜", cite: { source: "$s1", quote: "会上说苹果很甜" } }],
    detail: "会议上有人说苹果很甜。",
    ...overrides,
  };
}

function request(store: Store, ids: readonly string[], ops: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { token: token(store, ids), sources: [{ as: "$s1", kind: "会话", locator: "新会议", text: NEW_SOURCE }], ops, ...extra };
}

interface Outcome {
  readonly codes: string[];
  readonly details: ReadonlyArray<{ code: string; reason?: unknown; next?: unknown }>;
}

function commitOutcome(store: Store, body: Record<string, unknown>, actor = WRITER): Outcome {
  const result = commit(ctxOf(store, { entry: "cli", actor, at: AT }), body);
  if (result.ok) return { codes: result.warnings.map((item) => item.code), details: result.warnings };
  return { codes: [...result.errors.map((item) => item.code), ...result.questions.map((item) => item.code)], details: [...result.errors, ...result.questions.map((item) => ({ code: item.code, reason: item.ask, next: "问用户" }))] };
}

/** 派生表 + 事件数：拒绝前后必须完全一样。 */
function snapshot(store: Store): string {
  const tables = store.dumpTables();
  const derived = Object.fromEntries(Object.entries(tables).filter(([name]) => name.startsWith("d_")).map(([name, rows]) => [name, rows.map((row) => JSON.stringify(row)).sort()]));
  return JSON.stringify({ events: store.eventCount(), derived });
}

/** 复核用：开一次复核，取一块。 */
function reviewBlock(store: Store, actor = REVIEWER): { runId: string; block: BlockResult } {
  const run = start(asAgent(store, actor), "全库", ["可信"]);
  const runId = run.run?.run_id ?? "";
  const result = next(asAgent(store), runId, 100_000);
  if ("ok" in result) throw new Error("取块失败");
  return { runId, block: result };
}

function judgmentOf(view: BlockResult["block"][number]) {
  return {
    record_id: view.record_id,
    content_version: view.content_version,
    verdict: "一致" as const,
    key_points: view.key_points.map((keyPoint) => ({ kp_id: keyPoint.kp_id, cite: keyPoint.cite, verdict: "一致" as const })),
    uncited: view.uncited_sentences.map((sentence) => ({ sentence_no: sentence.sentence_no, verdict: "不重要" as const })),
  };
}

function proposal(target: string, value: string, extra: Partial<ProposalInput> = {}): ProposalInput {
  return { op: { op: "revise", target, aspect: "title", value }, summary: `标题从“记录${target}”改成“${value}”`, reason: "更准确", cites: [{ source: "s1", quote: "今天天气不错" }], ...extra };
}

function submitOutcome(store: Store, runId: string, body: Record<string, unknown>, actor = REVIEWER): Outcome {
  const result = submit(asAgent(store, actor), { run_id: runId, ...body });
  return { codes: [...result.errors.map((item) => item.code), ...result.warnings.map((item) => item.code)], details: [...result.errors, ...result.warnings] };
}

/**
 * 每个码：setup 准备好“只差一步”的状态（这里的写入不算在“库不变”里），trigger 只做那一步违规操作。
 */
interface Case {
  readonly setup?: (env: Env) => Record<string, unknown>;
  readonly extra?: NewEvent[];
  readonly trigger: (env: Env, prepared: Record<string, unknown>) => Outcome | Promise<Outcome>;
  /** NO_EFFECT 是“自动”：照常返回成功，只在回执里提示。 */
  readonly okWithWarning?: true;
}

const CASES: Readonly<Record<string, Case>> = {
  FORMAT_INVALID: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["R"]), ops: [] }) },
  IDEMPOTENCY_CONFLICT: {
    setup: ({ store }) => {
      commit(ctxOf(store, { entry: "cli", actor: WRITER, at: AT }), { ...request(store, ["R"], [validCreate()]), request_id: "req-fixed" });
      return {};
    },
    trigger: ({ store }) => commitOutcome(store, { ...request(store, ["R"], [validCreate({ title: "另一条" })]), request_id: "req-fixed" }),
  },
  NOT_READ: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["R"]), ops: [{ op: "revise", target: "B", aspect: "title", value: "乙的新标题" }] }) },
  STALE_READ: {
    trigger: ({ store }) => commitOutcome(store, { token: store.issueToken([{ record_id: "B", semantic_version: 0 }], AT), ops: [{ op: "revise", target: "B", aspect: "title", value: "乙的新标题" }] }),
  },
  NOT_FOUND: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ parent: "nope" })])) },
  CYCLE: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["A", "A1"]), ops: [{ op: "move", target: "A", parent: "A1" }] }) },
  TARGET_SUPERSEDED: {
    extra: [{ type: "record_superseded", actor: WRITER, at: AT, payload: { old_id: "B", new_id: "A1", children: [] } }],
    trigger: ({ store }) => commitOutcome(store, { token: token(store, ["B"]), ops: [{ op: "revise", target: "B", aspect: "title", value: "乙的新标题" }] }),
  },
  SELF_RELATION: { trigger: ({ store }) => commitOutcome(store, request(store, ["A"], [{ op: "relate", type: "相关", from: "A", to: "A", reason: "自己" }])) },
  NO_EFFECT: {
    okWithWarning: true,
    trigger: ({ store }) => commitOutcome(store, { token: token(store, ["B"]), ops: [{ op: "revise", target: "B", aspect: "title", value: "记录B" }] }),
  },
  REVIEW_SESSION_CANNOT_COMMIT: {
    setup: ({ store }) => {
      const connection = new McpConnection((call) => dispatch(store, { ...call, actor: REVIEWER, entry: "mcp", at: AT, reviewSession: call.session ?? null }));
      return { connection, started: connection.callTool("review", { action: "start" }) };
    },
    trigger: async ({ store }, prepared) => {
      await prepared["started"];
      const result = await (prepared["connection"] as McpConnection).callTool("commit", request(store, ["R"], [validCreate()]));
      const errors = (result.errors ?? []) as Array<{ code: string; reason?: unknown; next?: unknown }>;
      return { codes: errors.map((item) => item.code), details: errors };
    },
  },
  NOT_ONE_SENTENCE: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ purpose: "第一句。第二句" })])) },
  TOO_LONG: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ title: "很长的标题".repeat(8) })])) },
  KEY_POINTS_COUNT: {
    trigger: ({ store }) =>
      commitOutcome(store, { token: token(store, ["R"]), ops: [validCreate({ key_points: Array.from({ length: 6 }, (_, index) => ({ text: `第${"甲乙丙丁戊己"[index]}条` })), detail: "一。二。三。四。五。六。七。" })] }),
  },
  CITE_REQUIRED: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ key_points: [{ text: "苹果很甜", cite: { source: "$s1", quote: "会上说苹果很甜" } }, { text: "没有引文的结论" }], detail: "会议上有人说苹果很甜。另一句话。" })])) },
  QUOTE_NOT_FOUND: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ key_points: [{ text: "苹果很甜", cite: { source: "$s1", quote: "原文里没有这句" } }] })])) },
  QUOTE_AMBIGUOUS: {
    trigger: ({ store }) =>
      commitOutcome(store, { token: token(store, ["R"]), sources: [{ as: "$s1", kind: "会话", locator: "重复", text: "苹果很甜。梨也很甜。" }], ops: [validCreate({ key_points: [{ text: "很甜", cite: { source: "$s1", quote: "很甜" } }] })] }),
  },
  NUMBER_NOT_IN_QUOTE: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ key_points: [{ text: "苹果有 3 种甜法", cite: { source: "$s1", quote: "会上说苹果很甜" } }] })])) },
  SIMILAR_EXISTS: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ title: "记录B" })])) },
  BASIS_INVALID: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["R", "A"]), ops: [{ op: "update_root_state", record: "R", goal: "新目标", progress: "现状：新进展 [[A]]", basis: [{ record: "A", semantic_version: 99 }] }] }) },
  PROGRESS_FORMAT: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["R"]), ops: [{ op: "update_root_state", record: "R", goal: "新目标", progress: "现状：没有链接依据记录", basis: [] }] }) },
  TOPIC_MISSING_CHILD: {
    extra: Array.from({ length: 13 }, (_, index) => record(`W${index}`, "R")),
    trigger: ({ store }) =>
      commitOutcome(store, {
        token: token(store, ["R", "W0", "W1"]),
        ops: [
          { op: "create", as: "$t", parent: "R", title: "主题", purpose: "归一下组", key_points: [{ text: "这一组讲同一件事" }], detail: "下面两条讲同一件事：[[W0]]。" },
          { op: "move", target: "W0", parent: "$t" },
          { op: "move", target: "W1", parent: "$t" },
        ],
      }),
  },
  VAGUE_WORD: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ detail: "会议上有人说苹果很甜，效果显著。" })])) },
  ABBR_UNDEFINED: { trigger: ({ store }) => commitOutcome(store, request(store, ["R"], [validCreate({ detail: "会议上有人用 GPU 算过苹果很甜。" })])) },
  NOT_TOO_WIDE: {
    extra: [record("W0", "R"), record("W1", "R")],
    trigger: ({ store }) =>
      commitOutcome(store, {
        token: token(store, ["R", "W0", "W1"]),
        ops: [
          { op: "create", as: "$t", parent: "R", title: "主题", purpose: "归一下组", key_points: [{ text: "这一组讲同一件事" }], detail: "下面两条讲同一件事：[[W0]]、[[W1]]。" },
          { op: "move", target: "W0", parent: "$t" },
          { op: "move", target: "W1", parent: "$t" },
        ],
      }),
  },
  SUPERSEDE_CHILDREN_UNRESOLVED: { trigger: ({ store }) => commitOutcome(store, { token: token(store, ["A", "B"]), ops: [{ op: "supersede", old: "A", new: "B", children: [] }] }) },
  ASK_USER_EDITED: {
    extra: [{ type: "content_revised", actor: "user", at: AT, payload: { record_id: "B", aspect: "detail", value: "你亲手写的内容。" } }],
    trigger: ({ store }) => commitOutcome(store, { token: token(store, ["B"]), ops: [{ op: "revise", target: "B", aspect: "title", value: "Agent 的标题" }] }),
  },
  ASK_USER_DECISION: {
    extra: [{ type: "decision_marked", actor: "user", at: AT, payload: { record_id: "B" } }],
    trigger: ({ store }) => commitOutcome(store, { token: token(store, ["B"]), ops: [{ op: "revise", target: "B", aspect: "title", value: "Agent 的标题" }] }),
  },
  ASK_CONFIRMED_CONFLICT: {
    extra: [
      { type: "decision_marked", actor: "user", at: AT, payload: { record_id: "A" } },
      { type: "decision_marked", actor: "user", at: AT, payload: { record_id: "B" } },
    ],
    trigger: ({ store }) => commitOutcome(store, { token: token(store, ["A", "B"]), ops: [{ op: "relate", type: "矛盾", from: "A", to: "B", reason: "说法冲突", cite: { source: "s1", quote: "今天天气不错" } }] }),
  },
  ASK_TREE_CHANGE: { trigger: ({ store }) => commitOutcome(store, request(store, [], [validCreate({ parent: null, root_state: { goal: "新目标", progress: "下一步：新进展", basis: [] } })])) },
  QUESTION_MISMATCH: { trigger: ({ store }) => commitOutcome(store, { ...request(store, ["R"], [validCreate()]), answers: { q404: "好的" } }) },
  AUDIT_INCOMPLETE: {
    setup: ({ store }) => reviewBlock(store),
    trigger: ({ store }, prepared) => {
      const { runId, block } = prepared as { runId: string; block: BlockResult };
      const root = block.block.find((view) => view.record_id === "A");
      if (root === undefined) throw new Error("没有 A");
      return submitOutcome(store, runId, { tokens: [block.token], judgments: [{ ...judgmentOf(root), key_points: [] }] });
    },
  },
  REVIEW_INCOMPLETE: {
    setup: ({ store }) => reviewBlock(store),
    trigger: ({ store }, prepared) => {
      const result = finish(asAgent(store), (prepared as { runId: string }).runId);
      const errors = result.ok ? [] : [...result.errors];
      return { codes: errors.map((item) => item.code), details: errors };
    },
  },
  REVIEW_OP_NOT_IN_GOAL: {
    setup: ({ store }) => {
      // 好找目标只能改文字：提一个移动
      const runId = start(asAgent(store, REVIEWER), "全库", ["好找"]).run?.run_id ?? "";
      const result = next(asAgent(store), runId, 100_000);
      if ("ok" in result) throw new Error("取块失败");
      return { runId, block: result };
    },
    trigger: ({ store }, prepared) => {
      const { runId, block } = prepared as { runId: string; block: BlockResult };
      const target = block.block[0]?.record_id ?? "";
      const move: ProposalInput = { op: { op: "move", target, parent: null }, summary: "挪到顶层", reason: "试试", cites: [] };
      return submitOutcome(store, runId, { tokens: [block.token], seen: [target], proposals: [move] });
    },
  },
  SAME_WINDOW: {
    setup: ({ store }) => reviewBlock(store, WRITER),
    trigger: ({ store }, prepared) => {
      const { runId, block } = prepared as { runId: string; block: BlockResult };
      const view = block.block.find((item) => item.record_id === "B");
      if (view === undefined) throw new Error("没有 B");
      return submitOutcome(store, runId, { tokens: [block.token], judgments: [judgmentOf(view)] }, WRITER);
    },
  },
  NOT_SENTENCE_ALIGNED: {
    extra: [{ type: "content_revised", actor: WRITER, at: AT, payload: { record_id: "B", aspect: "detail", value: "第一句。第二句。" } }],
    setup: ({ store }) => ({ runId: start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "" }),
    trigger: ({ store }, prepared) =>
      submitOutcome(store, String(prepared["runId"]), {
        tokens: [token(store, ["B"])],
        proposals: [{ op: { op: "revise", target: "B", aspect: "detail", value: "改过的第一句。第二句。" }, summary: "改第一句", reason: "更准确", cites: [{ source: "s1", quote: "今天天气不错" }] }],
      }),
  },
  SUMMARY_MISMATCH: {
    extra: [{ type: "content_revised", actor: WRITER, at: AT, payload: { record_id: "B", aspect: "title", value: "跑了 20 次" } }],
    setup: ({ store }) => ({ runId: start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "" }),
    trigger: ({ store }, prepared) => submitOutcome(store, String(prepared["runId"]), { tokens: [token(store, ["B"])], proposals: [proposal("B", "跑了 16 次", { summary: "改了次数" })] }),
  },
  REJECTED_BEFORE: {
    setup: ({ store }) => {
      const runId = start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "";
      const first = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] });
      decide(asUser(store), first.proposals[0] ?? "", "拒绝", { comment: "别改" });
      return { runId };
    },
    trigger: ({ store }, prepared) => submitOutcome(store, String(prepared["runId"]), { tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] }),
  },
  PENDING_OVERLAP: {
    setup: ({ store }) => {
      const runId = start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "";
      submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] });
      return { runId };
    },
    trigger: ({ store }, prepared) => submitOutcome(store, String(prepared["runId"]), { tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的别的标题")] }),
  },
  // 只在网页上出现的 4 个码（用户在评审页操作时）
  REVIEW_STALE: {
    setup: ({ store }) => {
      const runId = start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "";
      const proposed = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] });
      store.appendEvents([{ type: "content_revised", actor: WRITER, at: AT, payload: { record_id: "B", aspect: "detail", value: "B 被直接改了。" } }]);
      return { id: proposed.proposals[0] ?? "" };
    },
    trigger: ({ store }, prepared) => outcomeOf(decide(asUser(store), String(prepared["id"]), "接受")),
  },
  DEP_NOT_ACCEPTED: {
    setup: ({ store }) => {
      const runId = start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "";
      const first = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] });
      const second = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的别的标题", { overlap: { pending_id: first.proposals[0] ?? "", mode: "继续" } })] });
      return { id: second.proposals[0] ?? "" };
    },
    trigger: ({ store }, prepared) => outcomeOf(decide(asUser(store), String(prepared["id"]), "接受")),
  },
  GROUP_NOT_CLEAN: { trigger: ({ store }) => outcomeOf(acceptGroup(asUser(store), "文字润色")) },
  UNDO_BLOCKED: {
    setup: ({ store }) => {
      const runId = start(asAgent(store, REVIEWER), "全库", ["可信"]).run?.run_id ?? "";
      const proposed = submit(asAgent(store, REVIEWER), { run_id: runId, tokens: [token(store, ["B"])], proposals: [proposal("B", "乙的标题")] });
      const accepted = decide(asUser(store), proposed.proposals[0] ?? "", "接受");
      commit(ctxOf(store, { entry: "cli", actor: WRITER, at: AT }), { token: token(store, ["B"]), ops: [{ op: "create", parent: "B", title: "乙下面的新记录", purpose: "补一条", key_points: [{ text: "补的结论" }], detail: "补的详细内容。" }] });
      return { id: accepted.decision_id ?? "" };
    },
    trigger: ({ store }, prepared) => outcomeOf(undo(asUser(store), String(prepared["id"]))),
  },
};

function outcomeOf(result: { errors: ReadonlyArray<{ code: string; reason?: unknown; next?: unknown }> }): Outcome {
  return { codes: result.errors.map((item) => item.code), details: result.errors };
}

export const J7_CODES = Object.keys(CASES).sort();

describe("J7 每个错误码恰好由它自己的那条规则触发", () => {
  test("T-60：这里的用例覆盖了规则总表附录里的每一个码（新加的码没写用例，这条就不过）", () => {
    expect(J7_CODES).toEqual(Object.keys(ERRORS).sort());
  });

  for (const [code, spec] of Object.entries(CASES)) {
    test(code, async () => {
      await withStore(spec.extra ?? [], async (env) => {
        const prepared = spec.setup?.(env) ?? {};
        const before = snapshot(env.store);
        const outcome = await spec.trigger(env, prepared);
        expect({ code, codes: [...new Set(outcome.codes)] }).toEqual({ code, codes: [code] });
        if (spec.okWithWarning !== true) expect(snapshot(env.store)).toBe(before);
        for (const detail of outcome.details) {
          expect(typeof detail.reason === "string" && detail.reason.length > 0).toBe(true);
          if (!WEB_CODES.has(code)) expect({ code, next: typeof detail.next === "string" && detail.next.length > 0 }).toEqual({ code, next: true });
        }
      });
    });
  }
});
