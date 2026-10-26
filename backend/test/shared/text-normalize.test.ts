import { describe, expect, test } from "bun:test";
import { normalizeText } from "../../../shared/text";

describe("T-03 规范化（规则总表 2.4）", () => {
  test("连续空格、制表符、换行混合", () => {
    expect(normalizeText("a  b\tc\nd")).toBe("a b c d");
    expect(normalizeText("a \t\n  b")).toBe("a b");
  });

  test("全角空格也算空白", () => {
    expect(normalizeText("a　　b")).toBe("a b");
    expect(normalizeText("　你好　")).toBe("你好");
  });

  test("去掉首尾空白", () => {
    expect(normalizeText("  你好  ")).toBe("你好");
    expect(normalizeText("\n\n你好\n\n")).toBe("你好");
  });

  test("全半角不被归一", () => {
    expect(normalizeText("ＡＢＣ，ｄ")).toBe("ＡＢＣ，ｄ");
    expect(normalizeText("abc, ABC")).toBe("abc, ABC");
  });

  test("大小写不被归一", () => {
    expect(normalizeText("AbC")).toBe("AbC");
    expect(normalizeText("Hello WORLD")).toBe("Hello WORLD");
  });

  test("空串与纯空白", () => {
    expect(normalizeText("")).toBe("");
    expect(normalizeText(" \t\n　")).toBe("");
  });
});
