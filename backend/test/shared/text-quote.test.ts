import { describe, expect, test } from "bun:test";
import { findQuote } from "../../../shared/text";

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
});
