import { describe, expect, test } from "bun:test";
import { charCount, textWidth } from "../../../shared/text";

describe("T-01 计数与字宽（规则总表 2.4）", () => {
  test("纯中文", () => {
    expect(charCount("你好世界")).toBe(4);
    expect(textWidth("你好世界")).toBe(4);
  });

  test("中英混排", () => {
    expect(charCount("你好ab")).toBe(4);
    expect(textWidth("你好ab")).toBe(3);
    // 中(1) 英(1) 空格(0.5) mixed(2.5) 空格(0.5) 排(1) = 6.5 → 7
    expect(textWidth("中英 mixed 排")).toBe(7);
  });

  test("全角标点算 1 字宽", () => {
    expect(charCount("（），。")).toBe(4);
    expect(textWidth("（），。")).toBe(4);
  });

  test("半角标点算 0.5 字宽", () => {
    expect(charCount(",.!?")).toBe(4);
    expect(textWidth(",.!?")).toBe(2);
  });

  test("生僻字：扩展 B 区算 1 个字符、1 字宽", () => {
    expect(charCount("𠀀")).toBe(1);
    expect(textWidth("𠀀")).toBe(1);
  });

  test("emoji：按码点计数，每个 0.5 字宽", () => {
    expect(charCount("😀")).toBe(1);
    expect(textWidth("😀")).toBe(1); // 0.5 向上取整
    // 组合 emoji：3 个 emoji + 2 个 ZWJ = 5 个字符，2.5 → 3 字宽
    expect(charCount("👨‍👩‍👧")).toBe(5);
    expect(textWidth("👨‍👩‍👧")).toBe(3);
  });

  test("空串", () => {
    expect(charCount("")).toBe(0);
    expect(textWidth("")).toBe(0);
  });

  test("奇数个半角字符向上取整", () => {
    expect(textWidth("a")).toBe(1);
    expect(textWidth("abc")).toBe(2);
    expect(textWidth("abcde")).toBe(3);
  });
});
