import { describe, expect, test } from "bun:test";
import { findQuote, normalizeText } from "../../../shared/text";
import { makeRandom } from "../support/scenario";
import { referenceFindQuote } from "../support/quote-reference";

function words(alphabet: readonly string[], maxLength: number): string[] {
  let row = [""];
  const result = [...row];
  for (let length = 1; length <= maxLength; length += 1) {
    row = row.flatMap((prefix) => alphabet.map((char) => prefix + char));
    result.push(...row);
  }
  return result;
}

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

  test("22,800 对短串穷举：与优化前完整结果相等，包括半个代理对和重叠命中", () => {
    const alphabet = ["a", "b", " ", "\n", "😀", "\ud83d", "\ude00"];
    const counts = { found: 0, ambiguous: 0, not_found: 0 };
    for (const source of words(alphabet, 3)) for (const quote of words(alphabet, 2)) {
      const expected = referenceFindQuote(source, quote);
      expect(findQuote(source, quote)).toEqual(expected);
      counts[expected.kind] += 1;
    }
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(100);
  });

  test("所有 JS 空白及形似空白的非空白字符：原文边界、未找到提示均与旧实现相等", () => {
    const spaces = ["\t", "\n", "\v", "\f", "\r", " ", "\u00a0", "\u1680", ...Array.from({ length: 11 }, (_, i) => String.fromCharCode(0x2000 + i)), "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff", "\u0085", "\u180e", "\u200b"];
    for (const space of spaces) {
      const source = `${space}甲${space}${space}😀乙${space}甲。ＡＢＣ！Apple？${space}`;
      for (const quote of ["甲 😀乙", `甲${space}😀乙`, "😀乙", "甲", "甲 乙", "ABC", "apple", space]) {
        expect(findQuote(source, quote)).toEqual(referenceFindQuote(source, quote));
      }
    }
    for (const [source, quote] of [["甲乙。甲丙。", "甲丁"], ["😀甲。😀乙。", "😀丙"], ["甲 乙。甲乙。", "甲 丁"], ["。！", "甲"], ["甲。乙。", "丙"]]) {
      expect(findQuote(source ?? "", quote ?? "")).toEqual(referenceFindQuote(source ?? "", quote ?? ""));
    }
  });

  test("6,000 组生成案例：命中、歧义、找不到及最近句子均与冻结的旧实现相等", () => {
    const random = makeRandom(104);
    const pieces = ["甲", "乙", "a", "b", "Ａ", "😀", "𠮷", "\ud83d", "\ude00", "e\u0301", "👩‍💻", " ", "\r\n", "\t", "\u3000", "\u00a0", "\ufeff", "。", "！", "?", ";"];
    const make = (length: number): string => Array.from({ length }, () => pieces[Math.floor(random() * pieces.length)] ?? "甲").join("");
    const counts = { found: 0, ambiguous: 0, not_found: 0 };
    for (let trial = 0; trial < 6000; trial += 1) {
      const raw = make(5 + Math.floor(random() * 25));
      const source = trial % 3 === 0 ? raw + raw : raw;
      const normalized = normalizeText(source);
      const from = Math.floor(random() * (normalized.length + 1));
      const quote = trial % 4 === 0 ? make(1 + Math.floor(random() * 8)) : normalized.slice(from, from + 1 + Math.floor(random() * 16));
      const expected = referenceFindQuote(source, quote);
      expect(findQuote(source, quote)).toEqual(expected);
      counts[expected.kind] += 1;
    }
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(100);
  });

  test("原文位置换算：随机原文（夹着各种空白、全角、表情）里任取一段引文，换算回去的原文片段规范化后正好是引文", () => {
    // 锁住 originalRange 的前提：规范化只动空白。以后改了 normalizeText 而没改换算，这里会失败。
    const random = makeRandom(2027);
    const pieces = ["苹果", "香蕉", "Ａｐｐｌｅ", "Apple", "apple", "😀", "，", "。", "12.5%", " ", "  ", "\n", "\t", "　", " \n "];
    for (let round = 0; round < 300; round += 1) {
      const source = Array.from({ length: 5 + Math.floor(random() * 30) }, () => pieces[Math.floor(random() * pieces.length)] ?? "").join("");
      // 按整字取（不把表情这种两格的字切成半个）
      const chars = Array.from(normalizeText(source));
      if (chars.length < 2) continue;
      const start = Math.floor(random() * (chars.length - 1));
      const end = start + 1 + Math.floor(random() * Math.min(8, chars.length - start - 1));
      const quote = chars.slice(start, end).join("").trim();
      if (quote.length === 0) continue;
      const result = findQuote(source, quote);
      if (result.kind !== "found") continue; // 出现多次的不定位
      expect(normalizeText(source.slice(result.originalStart, result.originalEnd))).toBe(normalizeText(quote));
    }
  });
});
