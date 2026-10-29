import { expect, test } from "bun:test";
import type { Encoder } from "../../src/search/encoder-process";
import { searchIndexOf } from "../../src/search/engine";
import { Semantic } from "../../src/search/semantic";
import { baseScenario } from "../support/scenario";
import { openTempStore } from "../support/helpers";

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
