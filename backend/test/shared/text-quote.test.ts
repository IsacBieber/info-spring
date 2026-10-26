import { describe, expect, test } from "bun:test";
import { findQuote, normalizeText } from "../../../shared/text";
import { makeRandom } from "../support/scenario";

describe("T-04 引文查找（规则总表 2.5）", () => {
  test("找到一处：返回规范化位置和原文位置", () => {
    const source = "第一句。第二句有苹果。";
    const result = findQuote(source, "苹果");
    expect(result.kind).toBe("found");
    if (result.kind !== "found") return;
    expect(result.originalStart).toBe(source.indexOf("苹果"));
    expect(result.originalEnd).toBe(source.indexOf("苹果") + 2);
    expect(result.start).toBe(source.indexOf("苹果"));
    expect(result.end).toBe(source.indexOf("苹果") + 2);
  });

  test("找不到：返回重合字最多的一句", () => {
    const result = findQuote("苹果香蕉都好吃。今天天气不错。", "苹果香蕉都甜");
    expect(result.kind).toBe("not_found");
    if (result.kind !== "not_found") return;
    expect(result.nearestSentence).toBe("苹果香蕉都好吃");
    expect(result.overlap).toBe(5);
  });

  test("找到两处：报歧义", () => {
    expect(findQuote("苹果。又见苹果。", "苹果")).toEqual({ kind: "ambiguous", count: 2 });
  });

  test("引文跨换行：规范化后应找到", () => {
    const result = findQuote("第一行 第二行", "行\n第二");
    expect(result.kind).toBe("found");
  });

  test("引文只差一个空白：规范化后应找到", () => {
    const result = findQuote("第一行 第二行", "第一行\n第二行");
    expect(result.kind).toBe("found");
    if (result.kind !== "found") return;
    expect(result.originalStart).toBe(0);
    expect(result.originalEnd).toBe("第一行 第二行".length);
  });

  test("引文只差全半角：应找不到", () => {
    expect(findQuote("ＡＢＣ苹果", "ABC苹果").kind).toBe("not_found");
    expect(findQuote("苹果，香蕉", "苹果,香蕉").kind).toBe("not_found");
  });

  test("空引文", () => {
    expect(findQuote("原文", "")).toEqual({ kind: "not_found", nearestSentence: "", overlap: 0 });
  });

  test("原文没有句子时，找不到也返回空提示", () => {
    expect(findQuote("。！", "苹果")).toEqual({
      kind: "not_found",
      nearestSentence: "",
      overlap: 0,
    });
  });

  test("空白、重叠命中与 UTF-16 边界保持原有语义", () => {
    expect(findQuote(" 甲\r\n\t乙😀丙 \u3000", "甲 乙😀")).toEqual({ kind: "found", start: 0, end: 5, originalStart: 1, originalEnd: 8 });
    expect(findQuote("aaaa", "aa")).toEqual({ kind: "ambiguous", count: 3 });
    expect(findQuote("😀", "\ud83d")).toEqual({ kind: "found", start: 0, end: 1, originalStart: 0, originalEnd: 2 });
    expect(findQuote("😀", "\ude00")).toEqual({ kind: "found", start: 1, end: 2, originalStart: 1, originalEnd: 2 });
    expect(findQuote(" \r\n\t\u3000", "苹果").kind).toBe("not_found");
  });

  test("500 个生成原文：位置与逐码点建立的完整位置表相等", () => {
    const random = makeRandom(104);
    const chars = ["甲", "乙", "a", "b", "😀", "𠮷", " ", "\r\n", "\t", "\u3000", "\u00a0", "\ufeff"];
    for (let trial = 0; trial < 500; trial += 1) {
      const source = Array.from({ length: 50 }, () => chars[Math.floor(random() * chars.length)] ?? "甲").join("");
      const starts: number[] = [];
      const ends: number[] = [];
      let normalized = "";
      // 参考实现为全部码点建表，不使用待测函数的边界定位算法。
      for (const match of source.matchAll(/\s+|\S/gu)) {
        const text = /^\s/u.test(match[0]) ? " " : match[0];
        if (text === " " && normalized.length === 0) continue;
        normalized += text;
        for (let unit = 0; unit < text.length; unit += 1) {
          starts.push(match.index + unit);
          ends.push(match.index + match[0].length);
        }
      }
      normalized = normalized.trimEnd();
      expect(normalized).toBe(normalizeText(source));
      const from = Math.floor(random() * normalized.length);
      const quote = normalizeText(normalized.slice(from, from + 1 + Math.floor(random() * 16)));
      if (quote.length === 0) continue;
      const positions: number[] = [];
      for (let pos = normalized.indexOf(quote); pos >= 0; pos = normalized.indexOf(quote, pos + 1)) positions.push(pos);
      const first = positions[0];
      if (positions.length > 1) expect(findQuote(source, quote)).toEqual({ kind: "ambiguous", count: positions.length });
      else if (first !== undefined) {
        const originalStart = starts[first];
        const originalEnd = ends[first + quote.length - 1];
        if (originalStart === undefined || originalEnd === undefined) throw new Error("参考位置表不完整");
        expect(findQuote(source, quote)).toEqual({ kind: "found", start: first, end: first + quote.length, originalStart, originalEnd });
      }
      else throw new Error("生成的引文必须在原文中");
    }
  });
});
