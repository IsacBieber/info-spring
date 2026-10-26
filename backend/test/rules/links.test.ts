/**
 * C11 链接格式（规则总表 C11）：`[[记录编号]]` 按完整链接匹配，不是子串匹配。
 * 用例：r12 与 r123 互为前缀时必须分开判定（T-22/规则总表 C11 的专门用例）。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { CommitRequest } from "../../../shared/schema/requests";
import { commit } from "../../src/ops/write";
import type { Library as Store } from "../../src/engine/library";
import { ctxOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T17:00:00+08:00";

function record(id: string, parent: string | null): NewEvent {
  return {
    type: "record_created",
    actor: "agent:test",
    at: AT,
    payload: {
      record_id: id,
      title: `记录${id}`,
      purpose: `${id}的目的`,
      key_points: [{ kp_id: "k1", text: `${id}的结论` }],
      detail: `${id}的详细内容。`,
      parent_id: parent,
      source_ids: [],
      ...(parent === null ? { root_state: { goal: "目标", progress: "进展", basis: [] } } : {}),
    },
  };
}

/** 根 R + 14 个子记录（超过过宽阈值 12），其中两个的编号是 r12 与 r123。 */
function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  const events: NewEvent[] = [record("R", null), record("r12", "R"), record("r123", "R")];
  for (let index = 0; index < 12; index += 1) events.push(record(`c${index}`, "R"));
  store.appendEvents(events);
  return { store, cleanup };
}

function topicRequest(store: Store, detail: string): CommitRequest {
  const ids = ["R", "r12", "r123", ...Array.from({ length: 12 }, (_, index) => `c${index}`)];
  return {
    token: store.issueToken(ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 1 })), AT),
    sources: [],
    answers: {},
    ops: [
      {
        op: "create",
        as: "$t",
        parent: "R",
        title: "主题记录",
        purpose: "这一组讲同一件事",
        key_points: [{ text: "这一组讲同一件事" }],
        detail,
      },
      { op: "move", target: "r12", parent: "$t" },
      { op: "move", target: "r123", parent: "$t" },
    ],
  };
}

describe("C11 链接按完整 [[记录编号]] 匹配", () => {
  test("只写 [[r123]] 不算链接到 r12：报 TOPIC_MISSING_CHILD，缺 r12", () => {
    const { store, cleanup } = setup();
    try {
      const result = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), topicRequest(store, "这一组讲同一件事：[[r123]]。"));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      const error = result.errors.find((item) => item.code === "TOPIC_MISSING_CHILD");
      expect(error).toBeDefined();
      expect([...(error?.["missing"] as string[])]).toEqual(["r12"]);
    } finally {
      cleanup();
    }
  });

  test("只写 [[r12]] 不算链接到 r123：缺 r123", () => {
    const { store, cleanup } = setup();
    try {
      const result = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), topicRequest(store, "这一组讲同一件事：[[r12]]。"));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      const error = result.errors.find((item) => item.code === "TOPIC_MISSING_CHILD");
      expect([...(error?.["missing"] as string[])]).toEqual(["r123"]);
    } finally {
      cleanup();
    }
  });

  test("两条都用完整链接时通过", () => {
    const { store, cleanup } = setup();
    try {
      const result = commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), topicRequest(store, "这一组讲同一件事：[[r12]]、[[r123]]。"));
      expect(result.ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});
