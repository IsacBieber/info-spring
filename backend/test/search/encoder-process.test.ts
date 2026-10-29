import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { EncoderProcess } from "../../src/search/encoder-process";

const fixture = resolve(import.meta.dir, "../support/fake-encoder.ts");

test("编码通信：日志、并发响应、畸形向量都不会让待处理请求丢失", async () => {
  const encoder = new EncoderProcess(process.execPath, fixture, {});
  try {
    await encoder.ready;
    const [first, second] = await Promise.all([encoder.encode(["缓存😀", "hello"]), encoder.encode(["另一个"])]);
    expect(first.map((vector) => [...vector])).toEqual([[3, 1], [5, 1]]);
    expect(second.map((vector) => [...vector])).toEqual([[3, 1]]);
    const bad = await encoder.encode(["bad"]).catch((error: Error) => error);
    expect(bad).toBeInstanceOf(Error);
    expect((bad as Error).message).toContain("格式不对");
    const count = await encoder.encode(["count"]).catch((error: Error) => error);
    expect(count).toBeInstanceOf(Error);
    expect((count as Error).message).toContain("数量不对");
    expect([...(await encoder.encode(["还可用"]))[0]!]).toEqual([3, 1]);
  } finally {
    encoder.close();
  }
});

test("关闭或子进程崩溃：在途请求全部结束，新请求立即失败", async () => {
  const encoder = new EncoderProcess(process.execPath, fixture, {});
  try {
    await encoder.ready;
    const waiting = encoder.encode(["hang"]).catch((error: Error) => error);
    encoder.close();
    expect((await waiting as Error).message).toContain("已关闭");
    const after = await encoder.encode(["new"]).catch((error: Error) => error);
    expect((after as Error).message).toContain("已退出");
  } finally {
    encoder.close();
  }
  const crashed = new EncoderProcess(process.execPath, fixture, {});
  try {
    await crashed.ready;
    const failed = await crashed.encode(["exit"]).catch((error: Error) => error);
    expect((failed as Error).message).toContain("退出了");
    expect(crashed.closed).toBe(true);
  } finally {
    crashed.close();
  }
});

test("真实 worker 的 stdin 把一个汉字拆成多批字节时仍原样编码", async () => {
  const child = Bun.spawn([process.execPath, "--preload", resolve(import.meta.dir, "../support/fake-transformers.ts"), resolve(import.meta.dir, "../../src/search/encoder-worker.ts")], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const line = async (): Promise<string> => {
    while (!buffer.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("worker 在响应前退出");
      buffer += decoder.decode(chunk.value, { stream: true });
    }
    const newline = buffer.indexOf("\n");
    const value = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    return value;
  };
  try {
    expect(JSON.parse(await line()).ready).toBe(true);
    const text = "缓存😀检索";
    const bytes = Buffer.from(JSON.stringify({ id: 1, texts: [text] }) + "\n");
    const split = bytes.indexOf(Buffer.from("缓")) + 1;
    child.stdin.write(bytes.subarray(0, split));
    await child.stdin.flush();
    await Bun.sleep(20);
    child.stdin.write(bytes.subarray(split));
    await child.stdin.flush();
    const message = JSON.parse(await line()) as { vectors: string[] };
    const vector = Buffer.from(message.vectors[0]!, "base64");
    expect(vector.readFloatLE(0)).toBe([...text].length);
    expect(vector.readFloatLE(4)).toBe(0);
  } finally {
    child.stdin.end();
    child.kill();
    await child.exited;
    reader.releaseLock();
  }
});
