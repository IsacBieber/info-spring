import { expect, test } from "bun:test";
import { citationSpans } from "../../../frontend/src/lib/citationSpans";

test("网页引文高亮使用后端同样的空白匹配，坐标指向完整原文", () => {
  const text = "开头😀。\n缓存\n\t预算　是二十万元。结束。";
  const spans = citationSpans(text, [{ key: "k1", quote: "缓存 预算 是二十万元" }]);
  expect(spans).toHaveLength(1);
  const span = spans[0]!;
  expect(span.key).toBe("k1");
  expect(text.slice(span.start, span.end)).toBe("缓存\n\t预算　是二十万元");
  expect(text.slice(0, span.start) + text.slice(span.start, span.end) + text.slice(span.end)).toBe(text);
});

test("高亮保持规则：空引文、歧义、全半角或大小写不同均不标成有效引用", () => {
  const text = "同一句。同一句。ABC１２３。";
  expect(citationSpans(text, [
    { key: "empty", quote: "" }, { key: "ambiguous", quote: "同一句" },
    { key: "case", quote: "abc１２３" }, { key: "width", quote: "ABC123" },
  ])).toEqual([]);
});
