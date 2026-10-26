import { expect, test } from "bun:test";
import { coalesceRefresh } from "../../../shared/refresh";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("同时刷新合并；读取期间的多次变化只补读一次，全程只有一个请求", async () => {
  const first = deferred();
  let calls = 0;
  let active = 0;
  let maxActive = 0;
  const refresh = coalesceRefresh(async () => {
    calls += 1;
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (calls === 1) await first.promise;
    active -= 1;
  });
  const reading = refresh();
  expect(refresh()).toBe(reading);
  await Promise.resolve();
  expect(calls).toBe(1);
  expect(refresh()).toBe(reading);
  expect(refresh()).toBe(reading);
  first.resolve();
  await reading;
  expect(calls).toBe(2);
  expect(maxActive).toBe(1);
  await refresh();
  expect(calls).toBe(3);
});

test("失败后仍能重试，包括读取函数同步抛错", async () => {
  let fail = true;
  let calls = 0;
  const refresh = coalesceRefresh(() => {
    calls += 1;
    if (fail) throw new Error("网络中断");
    return Promise.resolve();
  });
  await expect(refresh()).rejects.toThrow("网络中断");
  fail = false;
  await refresh();
  expect(calls).toBe(2);
});
