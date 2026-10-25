import { describe, expect, test } from "bun:test";
import { changeFingerprint, requestFingerprint } from "../../../shared/text";

describe("T-06 指纹（规则总表 2.7）", () => {
  test("键序不同的同一请求：指纹相同", () => {
    const left = requestFingerprint({ b: 1, a: { d: [3, 1], c: "x" } });
    const right = requestFingerprint({ a: { c: "x", d: [3, 1] }, b: 1 });
    expect(left).toBe(right);
    expect(left).toMatch(/^[0-9a-f]{64}$/);
  });

  test("任一字段不同则指纹不同", () => {
    const base = requestFingerprint({ a: 1, b: 2 });
    expect(requestFingerprint({ a: 1, b: 3 })).not.toBe(base);
    expect(requestFingerprint({ a: 2, b: 2 })).not.toBe(base);
    expect(requestFingerprint({ a: 1 })).not.toBe(base);
  });

  test("数组顺序不同则指纹不同", () => {
    expect(requestFingerprint([1, 2])).not.toBe(requestFingerprint([2, 1]));
  });

  test("改动指纹：新值规范化前后相同则相等", () => {
    expect(changeFingerprint("r1", "title", "  Hello   world ")).toBe(
      changeFingerprint("r1", "title", "Hello world"),
    );
    expect(changeFingerprint("r1", "title", "第一行\n第二行")).toBe(
      changeFingerprint("r1", "title", "第一行 第二行"),
    );
  });

  test("改动指纹：目标、处、新值任一不同则不同", () => {
    const base = changeFingerprint("r1", "title", "abc");
    expect(changeFingerprint("r2", "title", "abc")).not.toBe(base);
    expect(changeFingerprint("r1", "purpose", "abc")).not.toBe(base);
    expect(changeFingerprint("r1", "title", "abd")).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });
});
