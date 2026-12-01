/**
 * T-30 反向构造（部分）+ T-31 一次报全 + T-34 读集（M4 能覆盖的错误码）。
 * M5–M7 才有的码（评审队列/复核/回滚）在这里明确跳过。
 */
import { describe, expect, test } from "bun:test";
import { Library as Store } from "../../src/engine/library";
import { commit } from "../../src/ops/write";
import { resolveRequest } from "../../src/rules/plan";
import { CheckContext } from "../../src/rules/context";
import { runRules } from "../../src/rules/registry";
import { baseScenario, SOURCE_TEXT } from "../support/scenario";
import { ctxOf, openTempStore } from "../support/helpers";

const AT = "2026-10-26T08:00:00+08:00";
const SOURCE_NEW = "新的会议记录。苹果香蕉都好吃。";

function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  return { store, cleanup };
}

function tokenFor(store: Store, ids: readonly string[]): string {
  return store.issueToken(
    ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })),
    AT,
  );
}

function createRequest(token: string): Record<string, unknown> {
  return {
    token,
    sources: [{ as: "$s1", kind: "会话", locator: "新会议", text: SOURCE_NEW }],
    ops: [
      {
        op: "create",
        as: "$r9",
        parent: "r1",
        title: "新记录甲",
        purpose: "这是新记录的目的",
        key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
        detail: "这是详细内容。",
      },
    ],
  };
}

function firstOp(request: Record<string, unknown>): Record<string, unknown> {
  return (request["ops"] as Array<Record<string, unknown>>)[0] ?? {};
}

function run(store: Store, request: Record<string, unknown>) {
  return commit(ctxOf(store, { entry: "cli", actor: "agent:test", at: AT }), request);
}

function expectOneError(store: Store, request: Record<string, unknown>, code: string): void {
  const result = run(store, request);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.errors.map((item) => item.code);
  expect({ code, errors: codes }).toEqual({ code, errors: [code] });
}

describe("T-30 反向构造（M4 覆盖的错误码）", () => {
  test("FORMAT_INVALID：结构不对", () => {
    const { store, cleanup } = setup();
    try {
      expectOneError(store, { token: tokenFor(store, ["r1"]), ops: [] }, "FORMAT_INVALID");
    } finally {
      cleanup();
    }
  });

  test("NOT_READ：没读过的记录", () => {
    const { store, cleanup } = setup();
    try {
      expectOneError(store, { token: tokenFor(store, ["r1"]), ops: [{ op: "revise", target: "r2", aspect: "title", value: "改" }] }, "NOT_READ");
    } finally {
      cleanup();
    }
  });

  test("STALE_READ：读的是旧版本", () => {
    const { store, cleanup } = setup();
    try {
      const token = store.issueToken([{ record_id: "r2", semantic_version: 0 }], AT);
      expectOneError(store, { token, ops: [{ op: "revise", target: "r2", aspect: "title", value: "改" }] }, "STALE_READ");
    } finally {
      cleanup();
    }
  });

  test("NOT_FOUND：引用的记录不存在", () => {
    const { store, cleanup } = setup();
    try {
      expectOneError(store, { token: tokenFor(store, ["r1"]), ops: [{ op: "create", parent: "nope", title: "新", purpose: "目的", key_points: [{ text: "结论" }], detail: "细节。" }] }, "NOT_FOUND");
    } finally {
      cleanup();
    }
  });

  test("NOT_FOUND：revise 指定不存在的关键结论编号（key:<kp_id> / key_remove:<kp_id>）不报 INTERNAL", () => {
    const { store, cleanup } = setup();
    try {
      expectOneError(store, { token: tokenFor(store, ["r2"]), ops: [{ op: "revise", target: "r2", aspect: "key:k99", value: "改一条不存在的结论" }] }, "NOT_FOUND");
      expectOneError(store, { token: tokenFor(store, ["r2"]), ops: [{ op: "revise", target: "r2", aspect: "key_remove:k99", value: null }] }, "NOT_FOUND");
      const removeThenEdit = run(store, {
        token: tokenFor(store, ["r2"]),
        ops: [
          { op: "revise", target: "r2", aspect: "key_remove:k1", value: null },
          { op: "revise", target: "r2", aspect: "key:k1", value: "刚删掉又改" },
        ],
      });
      expect(removeThenEdit.ok).toBe(false);
      if (!removeThenEdit.ok) expect(removeThenEdit.errors.map((e) => e.code)).toEqual(["NOT_FOUND"]);
    } finally {
      cleanup();
    }
  });

  test("SELF_RELATION：记录连到自己", () => {
    const { store, cleanup } = setup();
    try {
      const request = {
        token: tokenFor(store, ["r1"]),
        sources: [{ as: "$s1", kind: "会话", locator: "x", text: SOURCE_NEW }],
        ops: [{ op: "relate", type: "支持", from: "r1", to: "r1", reason: "理由", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
      };
      expectOneError(store, request, "SELF_RELATION");
    } finally {
      cleanup();
    }
  });

  test("CYCLE：移动成环", () => {
    const { store, cleanup } = setup();
    try {
      expectOneError(store, { token: tokenFor(store, ["r1", "r2"]), ops: [{ op: "move", target: "r1", parent: "r2" }] }, "CYCLE");
    } finally {
      cleanup();
    }
  });

  test("TARGET_SUPERSEDED：改已被取代的记录", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([
        {
          type: "record_superseded",
          actor: "agent:test",
          at: AT,
          payload: { old_id: "r3", new_id: "r2", children: [] },
        },
      ]);
      const token = tokenFor(store, ["r3"]);
      expectOneError(store, { token, ops: [{ op: "revise", target: "r3", aspect: "title", value: "改" }] }, "TARGET_SUPERSEDED");
    } finally {
      cleanup();
    }
  });

  test("NOT_ONE_SENTENCE：标题有句末标点", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = { ...firstOp(request), title: "你好。世界" };
      expectOneError(store, request, "NOT_ONE_SENTENCE");
    } finally {
      cleanup();
    }
  });

  test("TOO_LONG：标题超过版面上限", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = { ...firstOp(request), title: "长".repeat(40) };
      expectOneError(store, request, "TOO_LONG");
    } finally {
      cleanup();
    }
  });

  test("VAGUE_WORD：模糊词没有数字或条件", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = { ...firstOp(request), detail: "效果良好。" };
      expectOneError(store, request, "VAGUE_WORD");
    } finally {
      cleanup();
    }
  });

  test("QUOTE_NOT_FOUND：引文不在原文里", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      const op = firstOp(request);
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...op,
        key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "这句不在原文里" } }],
      };
      expectOneError(store, request, "QUOTE_NOT_FOUND");
    } finally {
      cleanup();
    }
  });

  test("QUOTE_AMBIGUOUS：引文出现不止一处", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["sources"] as Array<Record<string, unknown>>)[0] = {
        as: "$s1",
        kind: "会话",
        locator: "重复原文",
        text: "苹果。又见苹果。",
      };
      const op = firstOp(request);
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...op,
        key_points: [{ text: "苹果可以吃", cite: { source: "$s1", quote: "苹果" } }],
      };
      expectOneError(store, request, "QUOTE_AMBIGUOUS");
    } finally {
      cleanup();
    }
  });

  test("C6：名字里的数字不核对（HY2、Hysteria2 不要求出现在引文里）", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...firstOp(request),
        key_points: [{ text: "HY2（Hysteria2 代理协议）上的苹果可以吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
      };
      const result = run(store, request);
      if (!result.ok) expect(result.errors.map((item) => item.code)).not.toContain("NUMBER_NOT_IN_QUOTE");
    } finally {
      cleanup();
    }
  });

  test("C6：一个字母加数字（Q3）里的数字照样核对，引文里没有就拒", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...firstOp(request),
        key_points: [{ text: "Q3（第三季度）的苹果都好吃", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
      };
      expectOneError(store, request, "NUMBER_NOT_IN_QUOTE");
    } finally {
      cleanup();
    }
  });

  test("NUMBER_NOT_IN_QUOTE：结论里的数字不在引文里", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      const op = firstOp(request);
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...op,
        key_points: [{ text: "有 12 个苹果", cite: { source: "$s1", quote: "苹果香蕉都好吃" } }],
      };
      expectOneError(store, request, "NUMBER_NOT_IN_QUOTE");
    } finally {
      cleanup();
    }
  });

  test("ABBR_UNDEFINED：缩写第一次出现没解释", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = { ...firstOp(request), purpose: "用 API 做点事" };
      expectOneError(store, request, "ABBR_UNDEFINED");
    } finally {
      cleanup();
    }
  });

  test("SIMILAR_EXISTS：标题与已有记录重复且没说明", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      const op = firstOp(request);
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...op,
        title: "根记录",
        key_points: [{ text: "苹果可以吃" }],
        detail: "详细内容。",
      };
      (request["sources"] as unknown[]) = [];
      expectOneError(store, request, "SIMILAR_EXISTS");
    } finally {
      cleanup();
    }
  });

  test("BASIS_INVALID：依据记录的版本不对", () => {
    const { store, cleanup } = setup();
    try {
      const request = {
        token: tokenFor(store, ["r1", "r2"]),
        ops: [{ op: "update_root_state", record: "r1", goal: "新目标", progress: "现状：新进展 [[r2]]", basis: [{ record: "r2", semantic_version: 99 }] }],
      };
      expectOneError(store, request, "BASIS_INVALID");
    } finally {
      cleanup();
    }
  });

  test("SUPERSEDE_CHILDREN_UNRESOLVED：取代没写全部子节点去向", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      const create = firstOp(request);
      (request["ops"] as Array<Record<string, unknown>>) = [
        create,
        { op: "supersede", old: "r1", new: "$r9", children: [] },
      ];
      expectOneError(store, request, "SUPERSEDE_CHILDREN_UNRESOLVED");
    } finally {
      cleanup();
    }
  });

  test("NO_EFFECT：没有实际变化，写入被丢弃并给警告", () => {
    const { store, cleanup } = setup();
    try {
      const result = run(store, { token: tokenFor(store, ["r2"]), ops: [{ op: "revise", target: "r2", aspect: "title", value: "子记录甲" }] });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.warnings.map((item) => item.code)).toContain("NO_EFFECT");
    } finally {
      cleanup();
    }
  });
});

describe("T-31 一次报全", () => {
  test("同时违反两条：返回的错误恰好是两者的并集", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"]));
      (request["ops"] as Array<Record<string, unknown>>)[0] = {
        ...firstOp(request),
        title: "长".repeat(40),
        detail: "效果良好。",
      };
      const result = run(store, request);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(new Set(result.errors.map((item) => item.code))).toEqual(new Set(["TOO_LONG", "VAGUE_WORD"]));
    } finally {
      cleanup();
    }
  });
});

describe("T-34 读集", () => {
  test("检查读到的记录与“不存在”的结论都登记在读集里", () => {
    const { store, cleanup } = setup();
    try {
      const request = createRequest(tokenFor(store, ["r1"])) as {
        sources: Array<{ as: string; kind: string; locator: string; text: string }>;
        ops: Array<Record<string, unknown>>;
        token: string;
      };
      const resolved = resolveRequest(request as never, {
        actor: "agent:test",
        at: AT,
        allocateRecordId: () => store.nextRecordId(),
        allocateRelationId: () => store.nextRelationId(),
      });
      const checks = new CheckContext(store.state, store.ledger, resolved, {
        tokenReads: new Map([["r1", store.semanticVersion("r1") ?? 0]]),
        actor: "agent:test",
        answers: {},
      });
      const result = runRules(checks);
      expect(result.errors).toEqual([]);
      expect(checks.reads.has("r1")).toBe(true); // 父节点
      for (const [recordId, version] of checks.reads) {
        expect(version).toBe(store.semanticVersion(recordId) ?? -1);
      }
      const readset = { negatives: [...checks.negatives] };
      expect(readset.negatives.some((entry) => entry.startsWith("title:"))).toBe(true);
    } finally {
      cleanup();
    }
  });
});
