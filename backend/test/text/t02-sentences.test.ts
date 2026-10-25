import { describe, expect, test } from "bun:test";
import { isOneSentence, splitSentences } from "../../../shared/text";

describe("T-02 切句与一句话（规则总表 2.4）", () => {
  test("每种句末标点都切", () => {
    expect(splitSentences("甲。乙！丙？丁；戊!己?庚;")).toEqual([
      "甲",
      "乙",
      "丙",
      "丁",
      "戊",
      "己",
      "庚",
    ]);
  });

  test("换行也切", () => {
    expect(splitSentences("甲\n乙\r\n丙")).toEqual(["甲", "乙", "丙"]);
  });

  test("连续标点“？！”", () => {
    expect(splitSentences("真的？！")).toEqual(["真的"]);
    expect(splitSentences("真的？！好")).toEqual(["真的", "好"]);
  });

  test("首尾空白、空句", () => {
    expect(splitSentences("  甲乙  ")).toEqual(["甲乙"]);
    expect(splitSentences("甲。  。乙")).toEqual(["甲", "乙"]);
    expect(splitSentences("")).toEqual([]);
    expect(splitSentences("。！？")).toEqual([]);
  });

  test("末尾无标点也是一句", () => {
    expect(splitSentences("甲乙")).toEqual(["甲乙"]);
  });

  test("一句话：句末标点只在最后一个字符或不出现", () => {
    expect(isOneSentence("你好")).toBe(true);
    expect(isOneSentence("你好。")).toBe(true);
    expect(isOneSentence("你好？")).toBe(true);
    expect(isOneSentence("你好；")).toBe(true);
    expect(isOneSentence("  你好。  ")).toBe(true);
    expect(isOneSentence("你好。世界")).toBe(false);
    expect(isOneSentence("你好？！")).toBe(false); // ？ 不在最后一个字符
    expect(isOneSentence("")).toBe(true);
  });

  test("英文缩写里的点不切", () => {
    expect(splitSentences("e.g. 这个说法")).toEqual(["e.g. 这个说法"]);
    expect(splitSentences("a.b.c 不是句子标点")).toEqual(["a.b.c 不是句子标点"]);
  });
});
