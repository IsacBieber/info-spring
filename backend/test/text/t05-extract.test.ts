import { describe, expect, test } from "bun:test";
import {
  CONDITION_WORDS,
  NEGATION_WORDS,
  VAGUE_WORDS,
  chineseNumeralToNumber,
  countAbbreviations,
  countConditions,
  countNegations,
  countNumbers,
  countTerms,
  countVagueWords,
  extractAbbreviations,
  extractNumbers,
  extractTerms,
  numberKey,
} from "../../../shared/text";

function tokens(text: string): Array<[string, string | null]> {
  return extractNumbers(text).map((token) => [token.value, token.unit]);
}

describe("T-05 机械抽取（规则总表 2.6）", () => {
  test("数字的各种形式：负号、unicode 负号、小数、千分位、百分号、分数、幂", () => {
    expect(tokens("亏了 -3.5%，又涨 +12，约 1,000.5，占 3/4，是 2^10")).toEqual([
      ["-3.5%", null],
      ["+12", null],
      ["1,000.5", null],
      ["3/4", null],
      ["2^10", null],
    ]);
    expect(tokens("−3")).toEqual([["-3", null]]);
  });

  test("中文数字换算成阿拉伯数字", () => {
    expect(chineseNumeralToNumber("两千零五")).toBe(2005);
    expect(chineseNumeralToNumber("十")).toBe(10);
    expect(chineseNumeralToNumber("十五")).toBe(15);
    expect(chineseNumeralToNumber("一百二十三")).toBe(123);
    expect(chineseNumeralToNumber("二零二五")).toBe(2025);
    expect(chineseNumeralToNumber("一万零一")).toBe(10001);
    expect(chineseNumeralToNumber("两万")).toBe(20000);
    expect(tokens("两千零五个")).toEqual([["2005", "个"]]);
  });

  test("数字带单位：后面紧跟的第一个汉字，或英文单词（可隔一个空格）", () => {
    expect(tokens("48 小时")).toEqual([["48", "小"]]);
    expect(tokens("60ms")).toEqual([["60", "ms"]]);
    expect(tokens("3 个")).toEqual([["3", "个"]]);
    expect(tokens("12.5%")).toEqual([["12.5%", null]]);
  });

  test("英文术语与代码标识符，区分大小写", () => {
    expect(extractTerms("用 Foo.bar、baz_1 和 A1 试")).toEqual(["Foo.bar", "baz_1", "A1"]);
    expect(extractTerms("API 和 api 是两个词")).toEqual(["API", "api"]);
    expect(countTerms("API API")).toEqual(new Map([["API", 2]]));
  });

  test("大写缩写：至少两个字符，按词边界", () => {
    expect(extractAbbreviations("API 与 HTTP2，A 不算；APIs 不算")).toEqual(["API", "HTTP2"]);
    expect(countAbbreviations("用 API 调 API")).toEqual(new Map([["API", 2]]));
  });

  test("否定词：每个词都至少能抽到一例", () => {
    const counts = countNegations([...NEGATION_WORDS].join("，"));
    for (const word of NEGATION_WORDS) {
      expect(counts.get(word) ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  test("条件词：每个词都至少能抽到一例", () => {
    const counts = countConditions([...CONDITION_WORDS].join("，"));
    for (const word of CONDITION_WORDS) {
      expect(counts.get(word) ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  test("模糊词：每个词都至少能抽到一例", () => {
    const counts = countVagueWords([...VAGUE_WORDS].join("，"));
    for (const word of VAGUE_WORDS) {
      expect(counts.get(word) ?? 0).toBeGreaterThanOrEqual(1);
    }
  });

  test("同一类按多重集合计数：同一个词出现几次就算几次", () => {
    expect(countNegations("不不不")).toEqual(new Map([["不", 3]]));
    expect(countVagueWords("明显，明显")).toEqual(new Map([["明显", 2]]));
  });

  test("数字按（值，单位）合成一项计数", () => {
    expect(countNumbers("48 小时，又 48 小时")).toEqual(new Map([[numberKey({ text: "48", value: "48", unit: "小" }), 2]]));
  });
});
