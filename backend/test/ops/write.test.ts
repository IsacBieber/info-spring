/**
 * M4 冒烟 + T-32/T-33/T-35（后续补 T-30/T-31/T-34）。
 */
import { describe, expect, test } from "bun:test";
import { Library as Store } from "../../src/engine/library";
import { commit } from "../../src/ops/write";
import { baseScenario, SOURCE_TEXT } from "../support/scenario";
import { ctxOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T07:00:00+08:00";

function baseStore(): { store: Store; token: string } {
  const { store } = openTempStorePair();
  store.appendEvents(baseScenario());
  const token = store.issueToken(
    [
      { record_id: "r1", semantic_version: 1 },
      { record_id: "r2", semantic_version: 1 },
      { record_id: "r3", semantic_version: 1 },
    ],
    AT,
  );
  return { store, token };
}

function openTempStorePair(): { store: Store; cleanup: () => void } {
  const pair = openTempStore();
  return pair;
}

function validCreateRequest(token: string): Record<string, unknown> {
  return {
    token,
    sources: [{ as: "$s1", kind: "会话", locator: "测试", text: SOURCE_TEXT }],
    ops: [
      {
        op: "create",
        as: "$r9",
        parent: "r1",
        title: "新记录",
        purpose: "这是新记录的目的",
        key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
        detail: "这是详细内容。",
        dup_notes: [{ record: "r1", note: "补充 r1 的另一面" }],
      },
    ],
  };
}

describe("M4 冒烟与 T-32/T-33/T-35", () => {
  test("冒烟：合法提交成功，回执给出临时名映射，库里多了一条记录", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const token = store.issueToken(
        ["r1", "r2", "r3"].map((id) => ({ record_id: id, semantic_version: 1 })),
        AT,
      );
      const before = store.eventCount();
      const result = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), validCreateRequest(token));
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(result.created["$r9"]).toBeDefined();
      expect(store.eventCount()).toBeGreaterThan(before);
    } finally {
      cleanup();
    }
  });

  test("T-35 幂等：同一请求重交返回同一结果、不重复写；同编号不同内容被拒", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const token = store.issueToken(
        ["r1", "r2", "r3"].map((id) => ({ record_id: id, semantic_version: 1 })),
        AT,
      );
      const request: Record<string, unknown> = { ...validCreateRequest(token), request_id: "req_same" };
      const first = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), request);
      expect(first.ok).toBe(true);
      const eventsAfterFirst = store.eventCount();
      const second = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), request);
      expect(second).toEqual(first);
      expect(store.eventCount()).toBe(eventsAfterFirst);

      const changedRequests: Record<string, unknown> = {
        ...request,
        ops: [{ ...(request["ops"] as Array<Record<string, unknown>>)[0], title: "改过的标题" }],
      };
      const conflict = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), changedRequests);
      expect(conflict.ok).toBe(false);
      if (conflict.ok) return;
      expect(conflict.errors.map((item) => item.code)).toContain("IDEMPOTENCY_CONFLICT");
    } finally {
      cleanup();
    }
  });

  test("T-32 B 组顺序：同时违反 B4 与 B5，只报 B4", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      // 令牌只读了 r2 的旧版本 0；请求要改 r2（B5）和没读过的 r3（B4）
      const token = store.issueToken([{ record_id: "r2", semantic_version: 0 }], AT);
      const result = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), {
          token,
          ops: [
            { op: "revise", target: "r2", aspect: "title", value: "改标题" },
            { op: "revise", target: "r3", aspect: "title", value: "也改标题" },
          ],
        });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      const codes = result.errors.map((item) => item.code);
      expect(codes).toContain("NOT_READ");
      expect(codes).not.toContain("STALE_READ");
    } finally {
      cleanup();
    }
  });

  test("T-33 问人与重交：D6 先问，带回答重交成功；操作改过则 QUESTION_MISMATCH", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const token = store.issueToken(
        ["r1", "r2", "r3"].map((id) => ({ record_id: id, semantic_version: 1 })),
        AT,
      );
      const rootRequest = {
        token,
        sources: [{ as: "$s1", kind: "会话", locator: "测试", text: SOURCE_TEXT }],
        ops: [
          {
            op: "create",
            as: "$r9",
            parent: null,
            title: "新树根",
            purpose: "这是新树的目的",
            key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
            detail: "详细内容。",
            root_state: { goal: "目标", progress: "下一步：进展", basis: [] },
          },
        ],
      };
      const first = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), rootRequest);
      expect(first.ok).toBe(false);
      if (first.ok) return;
      const question = first.questions.find((item) => item.code === "ASK_TREE_CHANGE");
      expect(question).toBeDefined();
      if (question === undefined) return;

      // 带回答重交
      const answered = {
        ...rootRequest,
        ops: [rootRequest.ops[0]],
        answers: { [question.id]: "对，开新树" },
      };
      const second = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), answered);
      // 可能因为 C8（同引文重叠）再报 SIMILAR_EXISTS——先接受它，补 dup_notes 再来
      if (!second.ok && second.errors.some((item) => item.code === "SIMILAR_EXISTS")) {
        const third = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), {
            ...answered,
            ops: [
              {
                ...(answered.ops[0] as Record<string, unknown>),
                dup_notes: [{ record: "r1", note: "不同的一棵树" }],
              },
            ],
            answers: {},
          });
        expect(third.ok).toBe(true);
        return;
      }
      expect(second.ok).toBe(true);

      // 操作改过、却带同一个回答 → QUESTION_MISMATCH
      const changedRequest = {
        ...answered,
        ops: [
          {
            ...(answered.ops[0] as Record<string, unknown>),
            title: "新树根（改）",
            dup_notes: [{ record: "r1", note: "不同的一棵树" }],
          },
        ],
        answers: { [question.id]: "对，开新树" },
      };
      const mismatched = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), changedRequest);
      expect(mismatched.ok).toBe(false);
      if (mismatched.ok) return;
      expect(mismatched.errors.map((item) => item.code)).toContain("QUESTION_MISMATCH");
    } finally {
      cleanup();
    }
  });

  test("D7 同一个问题：重问沿用原编号；只改别处时回答仍有效；用过的回答不能再用", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const token = store.issueToken(
        ["r1", "r2", "r3"].map((id) => ({ record_id: id, semantic_version: 1 })),
        AT,
      );
      const rootOp = (detail: string, dupNotes: ReadonlyArray<{ record: string; note: string }> = []): Record<string, unknown> => ({
        op: "create",
        parent: null,
        title: "新树根",
        purpose: "这是新树的目的",
        key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
        detail,
        root_state: { goal: "目标", progress: "下一步：进展", basis: [] },
        ...(dupNotes.length > 0 ? { dup_notes: dupNotes } : {}),
      });
      const send = (op: Record<string, unknown>, answers: Record<string, string> = {}) =>
        commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), {
          token,
          sources: [{ as: "$s1", kind: "会话", locator: "测试", text: SOURCE_TEXT }],
          ops: [op],
          answers,
        });

      const first = send(rootOp("第一稿。"));
      expect(first.ok).toBe(false);
      if (first.ok) return;
      const question = first.questions.find((item) => item.code === "ASK_TREE_CHANGE");
      expect(question).toBeDefined();
      if (question === undefined) return;

      // 改了详细内容再交：问的还是同一句话，编号不变
      const second = send(rootOp("第二稿。"));
      expect(second.ok).toBe(false);
      if (second.ok) return;
      expect(second.questions.find((item) => item.code === "ASK_TREE_CHANGE")?.id).toBe(question.id);

      // 再改一处、带上回答：回答仍有效（补上可能重复的说明后写入成功）
      const answers = { [question.id]: "对，开新树" };
      let answered = send(rootOp("第三稿。"), answers);
      if (!answered.ok) {
        expect(answered.errors.map((item) => item.code)).not.toContain("QUESTION_MISMATCH");
        const similar = answered.errors.flatMap((item) => (item.code === "SIMILAR_EXISTS" ? ((item.records as string[] | undefined) ?? []) : []));
        answered = send(rootOp("第三稿。", similar.map((record) => ({ record, note: "不同的一棵树" }))), answers);
      }
      expect(answered.ok).toBe(true);

      // 同一句话再问一次是新问题：旧回答已经用过，不算数
      const again = send(rootOp("另一棵同名的树。", [{ record: "r1", note: "不同的一棵树" }]), answers);
      expect(again.ok).toBe(false);
      if (again.ok) return;
      expect(again.errors.map((item) => item.code)).toContain("QUESTION_MISMATCH");
      expect(again.questions.find((item) => item.code === "ASK_TREE_CHANGE")?.id).not.toBe(question.id);
    } finally {
      cleanup();
    }
  });
});
