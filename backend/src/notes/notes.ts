/**
 * 笔记与文件夹（M8；事件与派生值 2.4 的 8 种事件、3.6 搜索索引）。
 * 笔记不是记录：不进变化矩阵，块内容原样存，纯文字由程序从块转出。
 */
import type { StoredEvent } from "../../../shared/schema/events";
import type { ProjectionContext } from "../domain/projections/p";
import { deleteRows, getRowByPk, putRow } from "../domain/projections/p";
import type { TableMeta } from "../store/hash";

export const NOTES: TableMeta = {
  name: "d_notes",
  columns: ["note_id", "folder_id", "title", "blocks", "rev", "trashed"],
  pkColumns: ["note_id"],
};

export const FOLDERS: TableMeta = {
  name: "d_folders",
  columns: ["folder_id", "name", "parent_id"],
  pkColumns: ["folder_id"],
};

export const NOTE_TABLES: readonly TableMeta[] = [NOTES, FOLDERS];

interface Block {
  readonly type?: string;
  readonly props?: Record<string, unknown>;
  readonly content?: unknown;
  readonly children?: unknown;
}

/** 块转纯文字（事件与派生值 3.6：标题前加 #，列表加 -，待办加 [ ]/[x]，样式丢掉）。 */
export function blocksToPlainText(blocks: unknown): string {
  const lines: string[] = [];
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const raw of value) {
      if (typeof raw !== "object" || raw === null) continue;
      const block = raw as Block;
      const props = block.props ?? {};
      const text = blockText(block.content);
      switch (block.type) {
        case "heading": {
          const level = Number(props["level"] ?? 1);
          lines.push(`${"#".repeat(Math.max(1, Math.min(6, level)))} ${text}`);
          break;
        }
        case "bulletListItem":
          lines.push(`- ${text}`);
          break;
        case "numberedListItem":
          lines.push(`1. ${text}`);
          break;
        case "checkListItem":
          lines.push(`[${props["checked"] === true ? "x" : " "}] ${text}`);
          break;
        case "codeBlock":
          lines.push(text);
          break;
        default:
          if (text.length > 0) lines.push(text);
      }
      visit(block.children);
    }
  };
  visit(blocks);
  return lines.join("\n");
}

function blockText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const item of content) {
    if (typeof item === "string") {
      text += item;
      continue;
    }
    if (typeof item !== "object" || item === null) continue;
    const inline = item as { type?: string; text?: unknown; content?: unknown };
    if (typeof inline.text === "string") text += inline.text;
    else if (inline.type === "link" && typeof inline.content === "string") text += inline.content;
    else text += blockText(inline.content);
  }
  return text;
}

/** 把一条笔记/文件夹事件套用到派生表上（M8）。 */
export function applyNoteEvent(ctx: ProjectionContext, event: StoredEvent): void {
  const payload = event.payload;
  switch (event.type) {
    case "folder_created":
      putRow(ctx, FOLDERS, {
        folder_id: String(payload["folder_id"] ?? ""),
        name: String(payload["name"] ?? ""),
        parent_id: typeof payload["parent_id"] === "string" ? payload["parent_id"] : null,
      });
      return;
    case "folder_renamed": {
      const folderId = String(payload["folder_id"] ?? "");
      const existing = getRowByPk(ctx, FOLDERS, { folder_id: folderId });
      if (existing === null) return;
      putRow(ctx, FOLDERS, { ...existing, name: String(payload["name"] ?? "") });
      return;
    }
    case "folder_moved": {
      const folderId = String(payload["folder_id"] ?? "");
      const existing = getRowByPk(ctx, FOLDERS, { folder_id: folderId });
      if (existing === null) return;
      putRow(ctx, FOLDERS, {
        ...existing,
        parent_id: typeof payload["parent_id"] === "string" ? payload["parent_id"] : null,
      });
      return;
    }
    case "note_created":
      putRow(ctx, NOTES, {
        note_id: String(payload["note_id"] ?? ""),
        folder_id: String(payload["folder_id"] ?? ""),
        title: String(payload["title"] ?? ""),
        blocks: "[]",
        rev: 0,
        trashed: 0,
      });
      return;
    case "note_saved": {
      const noteId = String(payload["note_id"] ?? "");
      const existing = getRowByPk(ctx, NOTES, { note_id: noteId });
      if (existing === null) return;
      putRow(ctx, NOTES, {
        ...existing,
        blocks: JSON.stringify(payload["blocks"] ?? []),
        rev: Number(existing["rev"] ?? 0) + 1,
      });
      return;
    }
    case "note_moved": {
      const noteId = String(payload["note_id"] ?? "");
      const existing = getRowByPk(ctx, NOTES, { note_id: noteId });
      if (existing === null) return;
      putRow(ctx, NOTES, { ...existing, folder_id: String(payload["folder_id"] ?? "") });
      return;
    }
    case "note_trashed": {
      const noteId = String(payload["note_id"] ?? "");
      const existing = getRowByPk(ctx, NOTES, { note_id: noteId });
      if (existing === null) return;
      putRow(ctx, NOTES, { ...existing, trashed: 1 });
      return;
    }
    case "note_restored": {
      const noteId = String(payload["note_id"] ?? "");
      const existing = getRowByPk(ctx, NOTES, { note_id: noteId });
      if (existing === null) return;
      putRow(ctx, NOTES, { ...existing, trashed: 0 });
      return;
    }
    default:
      return;
  }
}

/** 笔记的纯文字（读操作用）。 */
export function notePlainText(storeBlocksText: string): string {
  try {
    return blocksToPlainText(JSON.parse(storeBlocksText));
  } catch {
    return "";
  }
}

/** 删除文件夹时不动笔记（文件夹不能删除；这里只给未来用）。 */
export function removeFolder(store: { db: { query: (sql: string) => { run: (...params: unknown[]) => void } } }, folderId: string): void {
  void store;
  void folderId;
  void deleteRows;
}

// ---------------------------------------------------------------------------
// 笔记操作（命令/网页用；一次调用追加一个事件）
// ---------------------------------------------------------------------------

export interface NoteOpResult {
  readonly ok: boolean;
  readonly note_id?: string;
  readonly error?: { readonly code: string; readonly reason: string };
}

export function createNote(
  store: import("../store/store").Store,
  input: { folderId: string; title: string; actor: string },
): NoteOpResult {
  const noteId = `note_${store.eventCount() + 1}`;
  store.appendEvents([
    {
      type: "note_created",
      actor: input.actor,
      at: new Date().toISOString(),
      payload: { note_id: noteId, folder_id: input.folderId, title: input.title },
    },
  ]);
  return { ok: true, note_id: noteId };
}

export function saveNote(
  store: import("../store/store").Store,
  input: { noteId: string; baseRev: number; blocks: unknown; actor: string },
): NoteOpResult {
  const existing = store.getRow("d_notes", "note_id = ?", [input.noteId]);
  if (existing === null) return { ok: false, error: { code: "NOT_FOUND", reason: "笔记不存在" } };
  const currentRev = Number(existing["rev"] ?? 0);
  if (currentRev !== input.baseRev) {
    return { ok: false, error: { code: "STALE_READ", reason: `笔记已被改过（当前第 ${currentRev} 版，你基于第 ${input.baseRev} 版）` } };
  }
  store.appendEvents([
    {
      type: "note_saved",
      actor: input.actor,
      at: new Date().toISOString(),
      payload: { note_id: input.noteId, base_rev: input.baseRev, blocks: input.blocks as never },
    },
  ]);
  return { ok: true, note_id: input.noteId };
}

export function trashNote(store: import("../store/store").Store, noteId: string, actor: string): NoteOpResult {
  store.appendEvents([{ type: "note_trashed", actor, at: new Date().toISOString(), payload: { note_id: noteId } }]);
  return { ok: true, note_id: noteId };
}

export function restoreNote(store: import("../store/store").Store, noteId: string, actor: string): NoteOpResult {
  store.appendEvents([{ type: "note_restored", actor, at: new Date().toISOString(), payload: { note_id: noteId } }]);
  return { ok: true, note_id: noteId };
}

export function createFolder(
  store: import("../store/store").Store,
  input: { name: string; parentId: string | null; actor: string },
): string {
  const folderId = `folder_${store.eventCount() + 1}`;
  store.appendEvents([
    {
      type: "folder_created",
      actor: input.actor,
      at: new Date().toISOString(),
      payload: { folder_id: folderId, name: input.name, parent_id: input.parentId },
    },
  ]);
  return folderId;
}