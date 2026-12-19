import { expect, test } from "bun:test";
import { defaults, paperStyle, typography } from "../../../frontend/src/lib/typography";
import { copyBlocks, splitImport, templates } from "../../../frontend/src/lib/noteTemplates";
import { foldedBlocks, inspectNote, noteIndex, parseReference, reference, reorder, toggleTask } from "../../../frontend/src/lib/noteDocument";
import { note as readNotes } from "../../src/ops/read";
import { snapshot } from "../../src/ops/web";
import { asUser, openTempStore } from "../support/helpers";
import { blocksToPlainText, createNote, saveNote, trashNote } from "../../src/ops/notes";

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

test("正文标签支持中文、路径与跨格式，排除代码、网址和重复项", () => {
  const info = inspectNote([
    { type: "paragraph", content: [
      { type: "text", text: "见 #检" }, { type: "text", text: "索/算法，#Web-UI #web-ui", styles: { bold: true } },
      { type: "text", text: " #忽略", styles: { code: true } },
    ] },
    { type: "codeBlock", content: "#include" },
    { type: "paragraph", content: "https://example.org/#abc ## 标题", children: [{ type: "paragraph", content: "#子项" }] },
    { type: "table", content: { rows: [{ cells: [["#测试"], ["#表格"]] }] } },
  ]);
  expect(info.tags).toEqual(["检索/算法", "web-ui", "子项", "测试", "表格"]);
});

test("清单只改变所选的嵌套待办，保留图片、样式和链接，拒绝错误路径", () => {
  const item = { id: "x", type: "checkListItem", props: { checked: false, textColor: "blue" }, content: [ref] };
  const blocks = [{ id: "a", children: [item] }, { type: "image", props: { url: "data:fake" } }];
  const [task] = inspectNote(blocks).tasks;
  if (!task) throw new Error("未提取待办");
  expect(task).toEqual({ id: "x", text: "读书清单", checked: false, path: [0, 0] });
  const changed = toggleTask(blocks, task);
  if (!changed) throw new Error("没有修改");
  expect(changed[1]).toBe(blocks[1]);
  expect(changed[0]).toEqual({ id: "a", children: [{ ...item, props: { checked: true, textColor: "blue" } }] });
  expect(item.props.checked).toBe(false);
  expect(toggleTask(changed, task)).toBeNull();
  expect(toggleTask(blocks, { ...task, id: "unknown" })).toBeNull();
  expect(toggleTask(blocks, { ...task, path: [1] })).toBeNull();
});

test("沿用笔记分配新块 ID，重置勾选不影响来源，链接仍指向原目标", () => {
  const original = [{ id: "p", children: [{ type: "checkListItem", id: "q", props: { checked: true }, content: [ref] }] }];
  const duplicate = inspectNote(copyBlocks(original, true));
  expect(duplicate.ids[0]).not.toBe("p");
  expect(duplicate.tasks[0]?.id).not.toBe("q");
  expect(duplicate.tasks[0]?.checked).toBe(false);
  expect(duplicate.refs).toEqual([target]);
  expect(inspectNote(copyBlocks(original, false)).tasks[0]?.checked).toBe(true);
  expect(inspectNote(original).tasks[0]?.checked).toBe(true);
});

test("Markdown 只取首行一级标题，TXT 保留符号，模板与文本可由后台完整提取", () => {
  expect(splitImport("source.MD", "\uFEFF# 题目\r\n\r\n## 小节")).toEqual({ title: "题目", body: "## 小节", markdown: true });
  expect(splitImport("a.md", "## 小节").body).toBe("## 小节");
  expect(splitImport("a.md", "#\n不是标题").body).toBe("#\n不是标题");
  const input = splitImport("文本.txt", "# 原文\r\n**保留**");
  expect(input).toEqual({ title: "文本", body: "# 原文\n**保留**", markdown: false });
  const blocks = copyBlocks(input.body.split("\n").map(content => ({ type: "paragraph", content })), false);
  expect(blocksToPlainText(blocks)).toBe(input.body);
  for (const template of templates) {
    const copy = copyBlocks(template.blocks, false);
    for (const heading of inspectNote(copy).headings) expect(blocksToPlainText(copy)).toContain("## " + heading.title);
  }
});

test("跨笔记清单保存遵守版本检查，回收站能预览、恢复并保留修改", () => {
  const { store, cleanup } = openTempStore();
  try {
    const user = asUser(store);
    const n = createNote(user, { title: "清单", folderId: "" });
    if (!n.ok) throw new Error(n.error.reason);
    const blocks = copyBlocks([{ type: "checkListItem", content: "返回原文" }], false);
    const input = { noteId: n.id, blocks, baseRev: 0 };
    expect(saveNote(user, input).ok).toBe(true);
    const changed = toggleTask(blocks, inspectNote(blocks).tasks[0]!);
    expect(saveNote(user, { ...input, blocks: changed!, baseRev: 1 }).ok).toBe(true);
    expect(saveNote(user, { ...input, baseRev: 1 })).toMatchObject({ ok: false, error: { code: "STALE_READ" } });
    expect(trashNote(user, n.id, true).ok).toBe(true);
    expect(snapshot(user).notes).toHaveLength(0);
    expect(readNotes(user, { id: n.id }).notes[0]).toMatchObject({ text: "[x] 返回原文", trashed: true });
    expect(trashNote(user, n.id, false).ok).toBe(true);
    expect(snapshot(user).notes[0]).toMatchObject({ title: "清单", blocks: changed, rev: 2 });
    expect(store.verify().ok).toBe(true);
  } finally {
    cleanup();
  }
});

test("首次使用和旧版页宽迁移，异常排版设置仅回退出错项", () => {
  expect(typography()).toEqual(defaults);
  expect(typography(undefined, 920)).toEqual({ ...defaults, width: 920 });
  expect(typography({ size: 30, face: -1, width: 600, leading: 1.8 }, 780)).toEqual({ ...defaults, width: 600 });
  expect(typography({ size: NaN, face: 1.1, leading: 0, width: 5000 })).toEqual(defaults);
  expect(typography({ size: 16, face: 2, width: 480, leading: 155 })).toEqual({ size: 16, face: 2, width: 480, leading: 155 });
});

test("排版只生成显示样式，行距跟随字号", () => {
  const layout = typography({ size: 24, face: 1, width: 1400, leading: 205 });
  expect(paperStyle(layout)).toEqual({
    maxWidth: 1400,
    "--paper-font": expect.stringContaining("Noto Serif SC"),
    "--paper-size": "24px",
    "--paper-leading": 2.05,
  });
});
