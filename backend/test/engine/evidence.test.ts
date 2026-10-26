/**
 * T-23 依据树（事件与派生值 4.2）：
 * 五种构造（删不在树上的边、删树上的边有/无替代、矛盾使起点失效、取代使中间记录失效）
 * 与参考实现比较“有依据”的集合，并检查依据父节点的三条不变量。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { Library as Store } from "../../src/engine/library";
import { computeStateOracle } from "../support/oracle-s";
import { baseScenario, SOURCE_TEXT } from "../support/scenario";
import { openTempStore } from "../support/helpers";

function recordCreated(recordId: string, title: string, options: { root?: boolean; parent?: string | null } = {}): NewEvent {
  return {
    type: "record_created",
    actor: "agent:test",
    at: "2026-10-26T04:00:00+08:00",
    payload: {
      record_id: recordId,
      title,
      purpose: `目的 ${title}`,
      key_points: [{ kp_id: "k1", text: `结论 ${title}` }],
      detail: `详细 ${title}`,
      parent_id: options.root === true ? null : (options.parent ?? null),
      source_ids: [],
      ...(options.root === true ? { root_state: { goal: "目标", progress: "进展", basis: [] } } : {}),
    },
  };
}

function support(relationId: string, from: string, to: string): NewEvent {
  return {
    type: "relation_added",
    actor: "agent:test",
    at: "2026-10-26T04:00:01+08:00",
    payload: { relation_id: relationId, type: "支持", from, to, reason: "支持理由" },
  };
}

function withdraw(relationId: string): NewEvent {
  return {
    type: "relation_withdrawn",
    actor: "agent:test",
    at: "2026-10-26T04:00:02+08:00",
    payload: { relation_id: relationId, reason: "撤回理由" },
  };
}

function judgment(recordId: string, verdict: "一致" | "有误" | "不确定"): NewEvent {
  return {
    type: "judgment_recorded",
    actor: "agent:reviewer",
    at: "2026-10-26T04:00:03+08:00",
    payload: {
      record_id: recordId,
      content_version: 1,
      run_id: "run1",
      verdict,
      key_points: [],
      uncited: [],
      note: "",
    },
  };
}

function evidenceFlags(store: Store): Map<string, number> {
  const rows = store.dumpTables()["d_s3_evidence"] ?? [];
  const map = new Map<string, number>();
  for (const row of rows) map.set(String(row["record_id"] ?? ""), Number(row["has_evidence"] ?? 0));
  return map;
}

function oracleFlags(store: Store): Map<string, number> {
  const oracle = computeStateOracle(store.readEvents(), [{ source_id: "s1", text: SOURCE_TEXT }]);
  const map = new Map<string, number>();
  for (const row of oracle["d_s3_evidence"] ?? []) map.set(String(row["record_id"] ?? ""), Number(row["has_evidence"] ?? 0));
  return map;
}

function checkInvariants(store: Store): void {
  const tables = store.dumpTables();
  const evidence = new Map<string, { has: number; parent: string | null }>();
  for (const row of tables["d_s3_evidence"] ?? []) {
    evidence.set(String(row["record_id"] ?? ""), {
      has: Number(row["has_evidence"] ?? 0),
      parent: typeof row["evidence_parent"] === "string" ? row["evidence_parent"] : null,
    });
  }
  const starts = new Map<string, number>();
  for (const row of tables["d_s2_startpoints"] ?? []) starts.set(String(row["record_id"] ?? ""), Number(row["is_start"] ?? 0));
  const supports = new Set<string>();
  for (const row of tables["d_p7_relations"] ?? []) {
    if (row["type"] === "支持") supports.add(`${String(row["from_id"] ?? "")}\u0000${String(row["to_id"] ?? "")}`);
  }
  for (const [recordId, node] of evidence) {
    if (node.has !== 1) {
      expect({ recordId, parent: node.parent }).toEqual({ recordId, parent: null });
      continue;
    }
    if (node.parent !== null) {
      // 指向的支持关系当前存在
      expect(supports.has(`${node.parent}\u0000${recordId}`)).toBe(true);
      // 父节点本身有依据
      expect(evidence.get(node.parent)?.has).toBe(1);
    } else {
      // 起点
      expect(starts.get(recordId)).toBe(1);
    }
    // 沿父节点往回走一定走到起点，不成环
    const seen = new Set<string>();
    let cursor: string | null = recordId;
    while (cursor !== null) {
      expect(seen.has(cursor)).toBe(false);
      seen.add(cursor);
      const parent: string | null = evidence.get(cursor)?.parent ?? null;
      cursor = parent;
    }
    expect(seen.size).toBeLessThanOrEqual(evidence.size);
  }
}

function assertMatchesOracle(store: Store): void {
  const actual = evidenceFlags(store);
  const expected = oracleFlags(store);
  expect([...actual.entries()].sort()).toEqual([...expected.entries()].sort());
}

describe("T-23 依据树", () => {
  test("删不在树上的边：有依据集合不变", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        recordCreated("A", "根甲", { root: true }),
        recordCreated("D", "根乙", { root: true }),
        recordCreated("B", "乙", { parent: "A" }),
        judgment("A", "一致"),
        judgment("D", "一致"),
        support("s1", "A", "B"),
        support("s2", "D", "B"),
      ]);
      const before = evidenceFlags(store);
      expect(before.get("B")).toBe(1);
      const parent = (store.dumpTables()["d_s3_evidence"] ?? []).find((row) => row["record_id"] === "B")?.["evidence_parent"];
      const otherEdge = parent === "A" ? "s2" : "s1";
      store.appendEvents([withdraw(otherEdge)]);
      expect(evidenceFlags(store).get("B")).toBe(1);
      assertMatchesOracle(store);
      checkInvariants(store);
    } finally {
      cleanup();
    }
  });

  test("删树上的边且有替代依据：仍然后依据", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        recordCreated("A", "根甲", { root: true }),
        recordCreated("D", "根乙", { root: true }),
        recordCreated("B", "乙", { parent: "A" }),
        judgment("A", "一致"),
        judgment("D", "一致"),
        support("s1", "A", "B"),
        support("s2", "D", "B"),
      ]);
      const parent = (store.dumpTables()["d_s3_evidence"] ?? []).find((row) => row["record_id"] === "B")?.["evidence_parent"];
      const treeEdge = parent === "A" ? "s1" : "s2";
      store.appendEvents([withdraw(treeEdge)]);
      expect(evidenceFlags(store).get("B")).toBe(1);
      assertMatchesOracle(store);
      checkInvariants(store);
    } finally {
      cleanup();
    }
  });

  test("删树上的边且没有替代：失去依据", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        recordCreated("A", "根甲", { root: true }),
        recordCreated("B", "乙", { parent: "A" }),
        judgment("A", "一致"),
        support("s1", "A", "B"),
      ]);
      expect(evidenceFlags(store).get("B")).toBe(1);
      store.appendEvents([withdraw("s1")]);
      expect(evidenceFlags(store).get("B")).toBe(0);
      assertMatchesOracle(store);
      checkInvariants(store);
    } finally {
      cleanup();
    }
  });

  test("矛盾使起点失效：下游失去依据", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        recordCreated("A", "根甲", { root: true }),
        recordCreated("C", "丙", { parent: "A" }),
        recordCreated("B", "乙", { parent: "A" }),
        judgment("A", "一致"),
        support("s1", "A", "B"),
      ]);
      expect(evidenceFlags(store).get("B")).toBe(1);
      store.appendEvents([
        {
          type: "relation_added",
          actor: "agent:test",
          at: "2026-10-26T04:00:04+08:00",
          payload: { relation_id: "c1", type: "矛盾", from: "A", to: "C", reason: "矛盾理由" },
        },
      ]);
      store.appendEvents([]);
      // A 变成有争议（S1=1）：它的出边失效，B 失去依据；A 自己仍是起点
      expect(evidenceFlags(store).get("B")).toBe(0);
      assertMatchesOracle(store);
      checkInvariants(store);
    } finally {
      cleanup();
    }
  });

  test("取代使中间记录失效：下游失去依据", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([
        recordCreated("A", "根甲", { root: true }),
        recordCreated("B", "乙", { parent: "A" }),
        recordCreated("C", "丙", { parent: "B" }),
        recordCreated("D", "丁", { parent: "A" }),
        judgment("A", "一致"),
        support("s1", "A", "B"),
        support("s2", "B", "C"),
      ]);
      expect(evidenceFlags(store).get("C")).toBe(1);
      store.appendEvents([
        {
          type: "record_superseded",
          actor: "agent:test",
          at: "2026-10-26T04:00:05+08:00",
          payload: { old_id: "B", new_id: "D", children: [] },
        },
      ]);
      // B 失效：B→C 这条边失效，C 失去依据
      expect(evidenceFlags(store).get("C")).toBe(0);
      assertMatchesOracle(store);
      checkInvariants(store);
    } finally {
      cleanup();
    }
  });
});

