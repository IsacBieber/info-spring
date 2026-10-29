/** M8 笔记：块转纯文字、保存冲突（I4）、回收站与恢复、笔记进搜索（T-45）。 */
import { describe, expect, test } from "bun:test";
import { blocksToPlainText, createFolder, createNote, saveNote, trashNote } from "../../src/ops/notes";
import { note, search } from "../../src/ops/read";
import { asAgent, asUser, openTempStore } from "../support/helpers";

const AT = "2026-10-26T12:00:00+08:00";

function blocks(): unknown[] {
  return [
    { type: "heading", props: { level: 2 }, content: [{ type: "text", text: "笔记标题" }] },
    { type: "bulletListItem", content: [{ type: "text", text: "第一点" }] },
    { type: "numberedListItem", content: [{ type: "text", text: "第二步" }] },
    { type: "checkListItem", props: { checked: true }, content: [{ type: "text", text: "已做的事" }] },
    { type: "checkListItem", props: { checked: false }, content: [{ type: "text", text: "要做的事" }] },
    { type: "codeBlock", content: [{ type: "text", text: "const x = 1;" }] },
    {
      type: "bulletListItem",
      content: [{ type: "text", text: "父项" }],
      children: [{ type: "bulletListItem", content: [{ type: "text", text: "子项" }] }],
    },
  ];
}

describe("M8 笔记与文件夹（T-45）", () => {
  test("表格的两种单元格格式都能转成文字，Agent 读取和检索不会漏掉", () => {
    const table = [{
      type: "table", content: { type: "tableContent", rows: [
        { cells: [[{ type: "text", text: "缓存预算" }], [{ type: "link", content: [{ type: "text", text: "二十万元" }] }]] },
        { cells: [{ type: "tableCell", content: [{ type: "text", text: "部署负责人" }] }, { type: "tableCell", content: [{ type: "text", text: "张三" }] }] },
      ] },
    }];
    expect(blocksToPlainText(table)).toBe("缓存预算\t二十万元\n部署负责人\t张三");
    const { store, cleanup } = openTempStore();
    try {
      const user = asUser(store, AT);
      const created = createNote(user, { folderId: "", title: "会议表格" });
      if (!created.ok) throw new Error("笔记没建成");
      expect(saveNote(user, { noteId: created.id, baseRev: 0, blocks: table }).ok).toBe(true);
      expect(note(asAgent(store), { id: created.id }).notes[0]?.text).toContain("二十万元");
      expect(search(asAgent(store), { query: "部署负责人" }).hits.map((hit) => hit.id)).toContain(created.id);
    } finally {
      cleanup();
    }
  });

  test("块转纯文字：标题/列表/待办/代码/嵌套", () => {
    const text = blocksToPlainText(blocks());
    expect(text).toContain("## 笔记标题");
    expect(text).toContain("- 第一点");
    expect(text).toContain("1. 第二步");
    expect(text).toContain("[x] 已做的事");
    expect(text).toContain("[ ] 要做的事");
    expect(text).toContain("const x = 1;");
    expect(text).toContain("- 子项");
  });

  test("创建/保存/冲突/回收站与恢复/搜索", () => {
    const { store, cleanup } = openTempStore();
    try {
      const user = asUser(store, AT);
      const folder = createFolder(user, { name: "工作", parentId: null });
      if (!folder.ok) throw new Error("文件夹没建成");
      const created = createNote(user, { folderId: folder.id, title: "会议记录" });
      if (!created.ok) throw new Error("笔记没建成");
      const noteId = created.id;

      expect(saveNote(user, { noteId, baseRev: 0, blocks: blocks() }).ok).toBe(true);
      const conflict = saveNote(user, { noteId, baseRev: 0, blocks: blocks() });
      expect(conflict.ok ? null : conflict.error.code).toBe("STALE_READ");
      expect(saveNote(user, { noteId, baseRev: 1, blocks: [...blocks(), { type: "paragraph", content: [{ type: "text", text: "追加的一段" }] }] }).ok).toBe(true);

      const listed = note(asAgent(store), { id: noteId });
      expect(listed.notes[0]?.title).toBe("会议记录");
      expect(listed.notes[0]?.text).toContain("追加的一段");

      expect(trashNote(user, noteId, true).ok).toBe(true);
      expect(note(asAgent(store), { id: noteId }).notes[0]?.trashed).toBe(true);
      expect(trashNote(user, noteId, false).ok).toBe(true);
      expect(note(asAgent(store), { id: noteId }).notes[0]?.trashed).toBe(false);

      const hits = search(asAgent(store, "agent:test", AT), { query: "追加的一段" });
      expect(hits.hits.some((hit) => hit.kind === "note" && hit.id === noteId)).toBe(true);

      expect(store.verify().ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});
