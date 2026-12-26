import { expect, test } from "bun:test";
import { excerptOf, matchName, matchPassage, noteLocation, type Hit } from "../../../frontend/src/lib/search";

const sample: Hit = {
  kind: "note", id: "note1", title: "旅行笔记", snippet: "旅行笔记", where: "标题",
  mode: "bigram", match: "both", path: [], terms: ["河岸", "渡口"],
  evidence: [{ where: "标题", text: "旅行笔记" }, { where: "笔记", text: "…沿着河岸走到了渡口，晚上原路返回。…" }],
};

test("搜索定位以命中段落为准，支持富文本、子块、表格和未分配的块编号", () => {
  const blocks = [
    { id: "p1", content: ["河岸的植物"] },
    { id: "p2", content: [{ text: "渡口" }], children: [
      { id: "p3", content: [{ text: "沿着河岸走到" }, { type: "link", content: [{ text: "了渡口" }] }, "，晚上原路返回。"] },
    ] },
  ];
  expect(noteLocation(blocks, sample)).toEqual({ id: "p3", path: [1, 0] });
  expect(noteLocation([{ type: "table", content: {
    rows: [{ cells: [[{ text: "河岸" }], [{ text: "渡口" }]] }],
  } }], sample)).toEqual({ id: "", path: [0] });
  expect(noteLocation(blocks, { ...sample, match: "title" })).toBeUndefined();
  expect(noteLocation([], sample)).toBeUndefined();
  expect(excerptOf(sample)).toBe(sample.evidence[1]!.text);
});

test("语义定位使用实际片段，不要求段落出现用户的原问题；弱线索有独立标签", () => {
  const hit: Hit = { ...sample, mode: "semantic", match: "semantic", terms: [] };
  const score = matchPassage(hit);
  expect(score("沿着河岸走到了渡口，晚上原路返回。")).toBeGreaterThan(score("如何出行"));
  expect(matchName(hit)).toBe("语义");
  expect(matchName({ ...hit, mode: "weak" })).toContain("弱匹配");
});
