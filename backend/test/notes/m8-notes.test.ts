/** M8 笔记：块转纯文字、保存冲突（I4）、回收站与恢复、笔记进搜索（T-45）。 */
import { describe, expect, test } from "bun:test";
import {
  blocksToPlainText,
  createFolder,
  createNote,
  restoreNote,
  saveNote,
  trashNote,
} from "../../src/notes/notes";
import { note, search } from "../../src/read/ops";
import { openTempStore } from "../store/helpers";

const AT = "2026-10-26T12:00:00+08:00";

function blocks(): unknown {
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
      const folderId = createFolder(store, { name: "工作", parentId: null, actor: "agent:test" });
      const created = createNote(store, { folderId, title: "会议记录", actor: "agent:test" });
      expect(created.ok).toBe(true);
      const noteId = created.note_id ?? "";

      const first = saveNote(store, { noteId, baseRev: 0, blocks: blocks(), actor: "agent:test" });
      expect(first.ok).toBe(true);
      const conflict = saveNote(store, { noteId, baseRev: 0, blocks: blocks(), actor: "user" });
      expect(conflict.ok).toBe(false);
      expect(conflict.error?.code).toBe("STALE_READ");
      const second = saveNote(store, { noteId, baseRev: 1, blocks: [...(blocks() as unknown[]), { type: "paragraph", content: [{ type: "text", text: "追加的一段" }] }], actor: "agent:test" });
      expect(second.ok).toBe(true);

      const listed = note(store, noteId);
      expect(listed.notes[0]?.title).toBe("会议记录");
      expect(listed.notes[0]?.text).toContain("追加的一段");

      expect(trashNote(store, noteId, "user").ok).toBe(true);
      expect(note(store, noteId).notes[0]?.trashed).toBe(true);
      expect(restoreNote(store, noteId, "user").ok).toBe(true);
      expect(note(store, noteId).notes[0]?.trashed).toBe(false);

      const hits = search(store, "追加的一段", AT);
      expect(hits.hits.some((hit) => hit.kind === "note" && hit.id === noteId)).toBe(true);

      const report = store.verifyFullReplay();
      expect(report.ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});
