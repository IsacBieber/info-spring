import { expect, test } from "bun:test";
import { foldedBlocks, inspectNote, noteIndex, parseReference, reference, reorder } from "../../../frontend/src/lib/noteDocument";
import { blocksToPlainText } from "../../src/ops/notes";

const target = { kind: "note", id: "note1" } as const;
const record = { kind: "record", id: "r2" } as const;
const ref = { type: "link", href: reference(target), content: [{ type: "text", text: "读书清单" }] };
const cite = { type: "link", href: reference(record), content: "资料" };
const text = { id: "p", type: "paragraph", content: [ref, ref], children: [{ type: "paragraph", content: [cite] }] };

test("内部引用与端口无关，不能误判外站、非法编码和相似路径", () => {
  expect(parseReference(ref.href)).toEqual(target);
  expect(parseReference(cite.href)).toEqual(record);
  for (const value of ["https://example.org/" + ref.href, "#spring/bogus/note1", "#spring/note/%2", "#spring/note/", "#spring/note/3/x"]) {
    expect(parseReference(value)).toBeUndefined();
  }
});

test("表格、子块和普通链接可读，引用去重，图片数据不计入字数或索引", () => {
  const blocks = [text, { type: "image", props: { url: "data:image/png;base64,000" } },
    { type: "table", content: { rows: [{ cells: [[cite], [{ type: "text", text: "表 格" }]] }] } }];
  const info = inspectNote(blocks);
  expect(info.refs).toEqual([target, record]);
  expect(info.chars).toBe(14);
  expect(info.text).not.toContain("base64");
  expect(blocksToPlainText(blocks)).toContain("读书清单读书清单");
  expect(blocksToPlainText(blocks)).toContain("资料");
});

test("折叠包含子章节，遇到同级或更高标题截止，展开父级后保留子级折叠，原文不变", () => {
  const h = (level: number, id: string) => ({ type: "heading", props: { level }, id, content: [ref] });
  const blocks = [h(2, "a"), text, h(3, "b"), { id: "q" }, h(2, "c"), { id: "x" }, h(1, "d")];
  const before = JSON.stringify(blocks);
  const info = inspectNote(blocks);
  expect(info.headings[0]?.title).toBe("读书清单");
  expect([...foldedBlocks(info, new Set(["a", "b"]))]).toEqual(["p", "b", "q"]);
  expect([...foldedBlocks(info, new Set(["b", "c"]))]).toEqual(["q", "x"]);
  expect([...foldedBlocks(info, new Set())]).toEqual([]);
  expect(JSON.stringify(blocks)).toBe(before);
});

test("反向引用按版本更新，改名、归档、恢复后不残留过期目标", () => {
  const index = noteIndex();
  const n = { id: "note2", rev: 1, blocks: [text] };
  const first = index([n]);
  expect(first.incoming.get(ref.href)).toEqual([n.id]);
  expect(index([{ ...n, title: "改名" } as typeof n]).info.get(n.id)).toBe(first.info.get(n.id));
  expect(index([{ ...n, rev: 2, blocks: [] }]).incoming.size).toBe(0);
  expect(index([]).info.size).toBe(0);
  expect(index([n]).incoming.get(cite.href)).toEqual([n.id]);
});

test("拖动标签或收藏只改变顺序，忽略已经关闭的目标", () => {
  const items = ["a", "b", "c"];
  expect(reorder(items, "a", "c")).toEqual(["b", "c", "a"]);
  expect(reorder(items, "c", "a")).toEqual(["c", "a", "b"]);
  expect(reorder(items, "c", "d")).toBe(items);
  expect(items).toEqual(["a", "b", "c"]);
});
