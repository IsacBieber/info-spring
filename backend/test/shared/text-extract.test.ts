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

  test("英文术语、代码标识符里的数字是名字的一部分，不算数字", () => {
    expect(tokens("HY2（Hysteria2 代理协议）、v2rayNG、IPv6")).toEqual([]);
    expect(tokens("x86_64 上跑了 3 次")).toEqual([["3", "次"]]);
  });

  test("例外：一个字母加数字（Q3、V1、x2、H100）里的数字是信息，照样算数字", () => {
    expect(tokens("Q3 营收")).toEqual([["3", "营"]]);
    expect(tokens("从 V1 升到 V2，快了 x2")).toEqual([["1", "升"], ["2", null], ["2", null]]);
    expect(tokens("H100 显卡、q10")).toEqual([["100", "显"], ["10", null]]);
    // 数字在前、字母在后仍是数字带单位
    expect(tokens("300Mbps，8443 端口")).toEqual([
      ["300", "Mbps"],
      ["8443", "端"],
    ]);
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

describe("2.6 中文数字的收窄：不表示数量的固定词不算数字", () => {
  test("统一、一致、一些、一般、唯一、一旦、进一步、万一、千万里的数字字不抽", () => {
    for (const text of ["要统一口径", "结果一致", "有一些问题", "一般来说", "唯一的办法", "一旦失败", "进一步分析", "万一出错", "千万别删"]) {
      expect({ text, numbers: tokens(text) }).toEqual({ text, numbers: [] });
    }
  });

  test("真正的数量照样抽：一个、两次、三千、第一、甲一", () => {
    expect(tokens("一个实验")).toEqual([["1", "个"]]);
    expect(tokens("跑了两次")).toEqual([["2", "次"]]);
    expect(tokens("三千条")).toEqual([["3000", "条"]]);
    expect(tokens("第一步")).toEqual([["1", "步"]]);
    expect(tokens("记录甲一")).toEqual([["1", null]]);
  });

  test("固定词和数量挨着时只跳过固定词：统一两个版本", () => {
    expect(tokens("统一两个版本")).toEqual([["2", "个"]]);
  });
});
