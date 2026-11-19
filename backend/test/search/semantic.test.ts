import { expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { next, start, type BlockResult } from "../../src/ops/review";
import type { Encoder } from "../../src/search/encoder-process";
import { searchIndexOf } from "../../src/search/engine";
import { disableSemantic, enableSemantic, Semantic } from "../../src/search/semantic";
import { baseScenario } from "../support/scenario";
import { asAgent, openTempStore } from "../support/helpers";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class FakeEncoder implements Encoder {
  readonly started = deferred<void>();
  readonly ready = this.started.promise;
  closed = false;
  readonly calls: string[][] = [];
  respond = async (texts: string[]): Promise<Float32Array[]> => texts.map(() => new Float32Array([1, 0]));
  encode(texts: string[]): Promise<Float32Array[]> {
    this.calls.push(texts);
    return this.respond(texts);
  }
  close(): void {
    this.closed = true;
    this.started.reject(new Error("closed"));
  }
}

test("模型加载期间查询立即走字面；关闭加载中的实例不会又注册后台任务", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const semantic = new Semantic(store, dir, "test", () => encoder);
  try {
    store.write(baseScenario());
    const starting = semantic.start();
    await semantic.prepareQuery("还没加载好");
    expect(encoder.calls).toEqual([]);
    semantic.close();
    await starting;
    searchIndexOf(store).sync(store.state);
    expect(semantic.snapshot().state).toBe("off");
    expect(encoder.closed).toBe(true);
    expect(encoder.calls).toEqual([]);
  } finally {
    semantic.close();
    cleanup();
  }
});

test("并发同一句查询只编码一次，结果可复用；关闭后停止排队和缓存写入", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const semantic = new Semantic(store, dir, "test", () => encoder);
  try {
    store.write(baseScenario());
    encoder.started.resolve();
    await semantic.start();
    // 等后台的小批次保存结束。
    for (let turn = 0; turn < 20 && semantic.snapshot().pending > 0; turn += 1) await Promise.resolve();
    expect(semantic.snapshot().pending).toBe(0);
    const response = deferred<Float32Array[]>();
    encoder.respond = () => response.promise;
    const first = semantic.prepareQuery("同一句查询");
    const second = semantic.prepareQuery("同一句查询");
    await Promise.resolve();
    const queries = () => encoder.calls.filter((texts) => texts[0]?.includes("同一句查询"));
    expect(queries().length).toBe(1);
    response.resolve([new Float32Array([1, 0])]);
    await Promise.all([first, second]);
    await semantic.prepareQuery("同一句查询");
    expect(queries().length).toBe(1);
    expect(semantic.source("同一句查询")).not.toBeNull();
    semantic.close();
    store.write([{ type: "content_revised", actor: "agent:test", at: "2026-10-29T00:00:00Z", payload: { record_id: "r2", aspect: "detail", value: "关闭后修改" } }]);
    const calls = encoder.calls.length;
    searchIndexOf(store).sync(store.state);
    await semantic.prepareQuery("关闭后查询");
    expect(encoder.calls.length).toBe(calls);
    expect(semantic.source("同一句查询")).toBeNull();
  } finally {
    semantic.close();
    cleanup();
  }
});

test("查询等待超时后接收迟到的编码，下次不重复提交", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const semantic = new Semantic(store, dir, "test", () => encoder);
  try {
    store.write(baseScenario());
    encoder.started.resolve();
    await semantic.start();
    for (let turn = 0; turn < 20 && semantic.snapshot().pending > 0; turn += 1) await Promise.resolve();
    const response = deferred<Float32Array[]>();
    encoder.respond = () => response.promise;
    await semantic.prepareQuery("比较慢的查询");
    expect(semantic.source("比较慢的查询")).toBeNull();
    response.resolve([new Float32Array([1, 0])]);
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    await semantic.prepareQuery("比较慢的查询");
    expect(encoder.calls.filter((texts) => texts[0]?.includes("比较慢的查询")).length).toBe(1);
    expect(semantic.source("比较慢的查询")).not.toBeNull();
  } finally {
    semantic.close();
    cleanup();
  }
});

test("重复内容只编码一次；关闭时在途的后台编码结束也不再写缓存", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const response = deferred<Float32Array[]>();
  encoder.respond = () => response.promise;
  const semantic = new Semantic(store, dir, "test", () => encoder);
  try {
    store.write(baseScenario());
    encoder.started.resolve();
    await semantic.start();
    const texts = encoder.calls.flat();
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.length).toBeGreaterThan(0);
    semantic.close();
    response.resolve(texts.map(() => new Float32Array([1, 0])));
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    expect(semantic.snapshot()).toMatchObject({ state: "off", pending: 0, encoded: 0 });
  } finally {
    semantic.close();
    cleanup();
  }
});

test("source() 的 entriesFor 缓存在记录修改后自动刷新，旧单位不再命中", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const near = new Float32Array([1, 0]);
  const far = new Float32Array([0, 1]);
  encoder.respond = async (texts) => texts.map((text) => (text.includes("旧独特信号") || text.includes("搜旧信号") ? near : far));
  const semantic = new Semantic(store, dir, "test", () => encoder);
  try {
    store.write(baseScenario());
    store.write([{ type: "content_revised", actor: "agent:test", at: "2026-10-29T00:00:00Z", payload: { record_id: "r2", aspect: "detail", value: "旧独特信号" } }]);
    encoder.started.resolve();
    await semantic.start();
    for (let turn = 0; turn < 20 && semantic.snapshot().pending > 0; turn += 1) await Promise.resolve();
    await semantic.prepareQuery("搜旧信号");

    const index = searchIndexOf(store);
    const firstSource = semantic.source("搜旧信号");
    expect(firstSource).not.toBeNull();
    expect(firstSource?.entriesFor?.(store.state)?.some((entry) => entry.unit.text === "旧独特信号")).toBe(true);
    expect(index.search(store.state, "完全不同字词", { vectors: firstSource }).hits.map((hit) => hit.id)).toContain("r2");

    store.write([{ type: "content_revised", actor: "agent:test", at: "2026-10-29T00:01:00Z", payload: { record_id: "r2", aspect: "detail", value: "替换成新内容" } }]);
    for (let turn = 0; turn < 20 && semantic.snapshot().pending > 0; turn += 1) await Promise.resolve();

    const secondSource = semantic.source("搜旧信号");
    const entries = secondSource?.entriesFor?.(store.state) ?? [];
    expect(entries.some((entry) => entry.unit.text === "旧独特信号")).toBe(false);
    expect(index.search(store.state, "完全不同字词", { vectors: secondSource }).hits.map((hit) => hit.id)).not.toContain("r2");
  } finally {
    semantic.close();
    cleanup();
  }
});

test("好读成体系复核复用已有记录向量，零新增编码即可发现跨树语义重复", async () => {
  const { store, dir, cleanup } = openTempStore();
  const encoder = new FakeEncoder();
  const sameTopic = new Float32Array([1, 0]);
  const other = new Float32Array([0, 1]);
  encoder.respond = async (texts) =>
    texts.map((text) => (text.includes("接口容错") || text.includes("断路保护") ? sameTopic : other));

  const at = "2026-10-29T00:00:00Z";
  const events: NewEvent[] = [
    {
      type: "record_created",
      actor: "agent:writer",
      at,
      payload: {
        record_id: "t1",
        title: "系统稳定性",
        purpose: "保证线上服务可用",
        key_points: [{ kp_id: "k1", text: "核心接口要有防护" }],
        detail: "系统稳定性相关实践。",
        parent_id: null,
        source_ids: [],
        root_state: { goal: "提高可用性", progress: "进行中", basis: [] },
      },
    },
    {
      type: "record_created",
      actor: "agent:writer",
      at,
      payload: {
        record_id: "c1",
        title: "接口容错",
        purpose: "下游超时时快速降级",
        key_points: [{ kp_id: "k1", text: "超时返回默认值" }],
        detail: "避免级联雪崩。",
        parent_id: "t1",
        source_ids: [],
      },
    },
    {
      type: "record_created",
      actor: "agent:writer",
      at,
      payload: {
        record_id: "t2",
        title: "运维手册",
        purpose: "记录常见排查步骤",
        key_points: [{ kp_id: "k1", text: "定期检查告警" }],
        detail: "运维手册相关步骤。",
        parent_id: null,
        source_ids: [],
        root_state: { goal: "规范运维", progress: "进行中", basis: [] },
      },
    },
    {
      type: "record_created",
      actor: "agent:writer",
      at,
      payload: {
        record_id: "c2",
        title: "断路保护",
        purpose: "外部服务故障时自动熔断",
        key_points: [{ kp_id: "k1", text: "错误率过高时切断流量" }],
        detail: "等待恢复探测。",
        parent_id: "t2",
        source_ids: [],
      },
    },
  ];

  try {
    store.write(events);
    const semantic = enableSemantic(store, dir, { model: "test", createEncoder: () => encoder });
    expect(semantic).not.toBeNull();
    encoder.started.resolve();
    await semantic!.start();
    for (let turn = 0; turn < 30 && semantic!.snapshot().pending > 0; turn += 1) await Promise.resolve();
    expect(semantic!.snapshot().pending).toBe(0);

    const callsBefore = encoder.calls.length;
    const started = start(asAgent(store, "agent:reviewer", at), ["t1"], ["好读成体系"]);
    expect(started.ok).toBe(true);
    const result = next(asAgent(store, "agent:reviewer", at), started.run!.run_id, 100_000) as BlockResult;
    expect(encoder.calls.length).toBe(callsBefore);
    expect(result.similar?.some((item) => item.record_id === "c1" && item.like === "c2")).toBe(true);
  } finally {
    disableSemantic(store);
    cleanup();
  }
});
