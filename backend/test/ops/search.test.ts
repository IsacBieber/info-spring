/**
 * 检索的命中强度：二元组命中（bigram）与单字兜底（weak）。
 *
 * 由来（2026-10-26 实伤）：查询“单例规矩”时，库里叫“单实验流程”，二元组 {单例}{例规} 一个都不命中，
 * 检索只按“规矩”给了部分结果，调用方无从判断“是弱相关还是库里没有”。这里补单字兜底与强弱标注。
 */
import { describe, expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import type { Library as Store } from "../../src/engine/library";
import { search } from "../../src/ops/read";
import { weakSimilarities } from "../../src/ops/search";
import { asAgent, openTempStore } from "../support/helpers";

const AT = "2026-10-26T09:00:00+08:00";

/** 一棵小树：A 讲“单实验流程”，B 讲“校准规矩”，C 与两者都无关。 */
function setup(): { store: Store; cleanup: () => void } {
  const { store, cleanup } = openTempStore();
  const events: NewEvent[] = [
    {
      type: "record_created",
      actor: "agent:test",
      at: AT,
      payload: {
        record_id: "a",
        title: "单实验流程：定义域与变量控制",
        purpose: "先定定义域，再控制变量",
        key_points: [{ kp_id: "k1", text: "写到真的跑，再保证跑得对" }],
        detail: "控制变量分 write 与 run 两步。",
        parent_id: null,
        source_ids: [],
        root_state: { goal: "目标", progress: "进展", basis: [] },
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: AT,
      payload: {
        record_id: "b",
        title: "校准规矩：机制未明不调参",
        purpose: "没搞明白机制之前不调参",
        key_points: [{ kp_id: "k1", text: "开跑前登记预言" }],
        detail: "规矩是纪律，不是建议。",
        parent_id: null,
        source_ids: [],
        root_state: { goal: "目标", progress: "进展", basis: [] },
      },
    },
    {
      type: "record_created",
      actor: "agent:test",
      at: AT,
      payload: {
        record_id: "c",
        title: "无关记录",
        purpose: "讲苹果与天气",
        key_points: [{ kp_id: "k1", text: "苹果可以吃" }],
        detail: "今天天气不错。",
        parent_id: null,
        source_ids: [],
        root_state: { goal: "目标", progress: "进展", basis: [] },
      },
    },
  ];
  store.appendEvents(events);
  return { store, cleanup };
}

describe("M5b 检索命中强度", () => {
  test("二元组命中照旧：正常结果 mode=bigram，weak=false", () => {
    const { store, cleanup } = setup();
    try {
      const result = search(asAgent(store, "agent:test", AT), { query: "单实验" });
      const hit = result.hits.find((item) => item.kind === "record" && item.id === "a");
      expect(hit?.mode).toBe("bigram");
      expect(result.weak).toBe(false);
      expect(result.hint).toBeUndefined();
    } finally {
      cleanup();
    }
  });

  test("二元组零命中时退到单字兜底：mode=weak，weak=true，并给换词提示", () => {
    const { store, cleanup } = setup();
    try {
      // “单例”与库里“单实验”没有共同二元组，只有单字命中。
      const result = search(asAgent(store, "agent:test", AT), { query: "单例" });
      const hits = result.hits.filter((item) => item.kind === "record");
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.every((item) => item.mode === "weak")).toBe(true);
      expect(hits.map((item) => item.id)).toContain("a");
      expect(result.weak).toBe(true);
      expect(result.hint).toContain("弱匹配");
    } finally {
      cleanup();
    }
  });

  test("连字面都不沾时返回空，并提示可能是术语不同（不是“库里没有”的结论）", () => {
    const { store, cleanup } = setup();
    try {
      const result = search(asAgent(store, "agent:test", AT), { query: "量子纠缠" });
      expect(result.hits).toEqual([]);
      expect(result.weak).toBe(true);
      expect(result.hint).toContain("没有命中");
      expect(result.hint).toContain("库里没有");
    } finally {
      cleanup();
    }
  });

  test("weakSimilarities：单字命中多者分高，稀字权重高", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([
        {
          type: "record_created",
          actor: "agent:test",
          at: AT,
          payload: {
            record_id: "x",
            title: "规模矩与例外",
            purpose: "只含单字相关",
            key_points: [],
            detail: "矩、例两个字都在，但不与查询相邻。",
            parent_id: null,
            source_ids: [],
            root_state: { goal: "目标", progress: "进展", basis: [] },
          },
        },
      ]);
      // 二元组 {矩例} 在库里不存在，只能走单字：x 同时含“矩”和“例”，应排在只含“矩”的 b 前。
      const scores = weakSimilarities(store.state, "矩例");
      expect(scores.has("x")).toBe(true);
      expect(scores.get("x") ?? 0).toBeGreaterThan(scores.get("b") ?? 0);
    } finally {
      cleanup();
    }
  });

  test("只搜一个字也走单字兜底，不直接返回空", () => {
    const { store, cleanup } = setup();
    try {
      const result = search(asAgent(store, "agent:test", AT), { query: "矩" });
      expect(result.hits.some((hit) => hit.id === "b")).toBe(true);
      expect(result.weak).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("原文按二元组命中后，兜底不再把同一份原文重复给一遍", () => {
    const { store, cleanup } = setup();
    try {
      store.appendEvents([{ type: "source_captured", actor: "agent:test", at: AT, payload: { source_id: "s9", kind: "会话", locator: "会话九", text: "这里只谈规矩和校准。", previous_source_id: null } }]);
      const hits = search(asAgent(store, "agent:test", AT), { query: "单例规矩" }).hits.filter((hit) => hit.kind === "source");
      expect(hits.map((hit) => hit.id)).toEqual([...new Set(hits.map((hit) => hit.id))]);
    } finally {
      cleanup();
    }
  });
});
