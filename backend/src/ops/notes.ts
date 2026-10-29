/**
 * 笔记与文件夹（事件与派生值 2.4、3.6）。笔记不是记录：不进变化矩阵，块内容原样存，纯文字由程序从块转出。
 * 只有你在网页上写笔记；Agent 只读（note 工具）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import type { OpContext } from "./context";

interface Block {
  readonly type?: string;
  readonly props?: Record<string, unknown>;
  readonly content?: unknown;
  readonly children?: unknown;
}

function inlineText(content: unknown): string {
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
    else text += inlineText(inline.content);
  }
  return text;
}

/** 块转纯文字：标题前加 #，列表加 -，待办加 [ ] / [x]，字号、字体、高亮这些样式丢掉（3.6）。 */
export function blocksToPlainText(blocks: unknown): string {
  const lines: string[] = [];
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const raw of value) {
      if (typeof raw !== "object" || raw === null) continue;
      const block = raw as Block;
      const props = block.props ?? {};
      const text = inlineText(block.content);
      switch (block.type) {
        case "table": {
          const content = block.content as { rows?: unknown } | null;
          if (content === null || typeof content !== "object" || !Array.isArray(content.rows)) break;
          for (const row of content.rows as Array<{ cells?: unknown } | null>) {
            if (row === null || typeof row !== "object" || !Array.isArray(row.cells)) continue;
            lines.push(row.cells.map((cell: unknown) => inlineText(Array.isArray(cell) ? cell : [cell])).join("\t"));
          }
          break;
        }
        case "heading":
          lines.push(`${"#".repeat(Math.max(1, Math.min(6, Number(props["level"] ?? 1))))} ${text}`);
          break;
        case "bulletListItem":
          lines.push(`- ${text}`);
          break;
        case "numberedListItem":
          lines.push(`1. ${text}`);
          break;
        case "checkListItem":
          lines.push(`[${props["checked"] === true ? "x" : " "}] ${text}`);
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

export type NoteResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: { readonly code: string; readonly reason: string } };

function write(ctx: OpContext, event: NewEvent, id: string): NoteResult {
  ctx.library.write([event]);
  return { ok: true, id };
}

function fail(code: string, reason: string): NoteResult {
  return { ok: false, error: { code, reason } };
}

export function createFolder(ctx: OpContext, input: { name: string; parentId: string | null }): NoteResult {
  if (input.parentId !== null && !ctx.library.state.folders.has(input.parentId)) return fail("NOT_FOUND", "父文件夹不存在");
  const id = `folder${ctx.library.ledger.nextCounter("seq.folder")}`;
  return write(ctx, { type: "folder_created", actor: ctx.actor, at: ctx.at, payload: { folder_id: id, name: input.name, parent_id: input.parentId } }, id);
}

export function renameFolder(ctx: OpContext, folderId: string, name: string): NoteResult {
  if (!ctx.library.state.folders.has(folderId)) return fail("NOT_FOUND", "文件夹不存在");
  return write(ctx, { type: "folder_renamed", actor: ctx.actor, at: ctx.at, payload: { folder_id: folderId, name } }, folderId);
}

export function moveFolder(ctx: OpContext, folderId: string, parentId: string | null): NoteResult {
  const folders = ctx.library.state.folders;
  if (!folders.has(folderId) || (parentId !== null && !folders.has(parentId))) return fail("NOT_FOUND", "文件夹不存在");
  for (let cursor = parentId; cursor !== null; cursor = folders.get(cursor)?.parent ?? null) if (cursor === folderId) return fail("CYCLE", "不能把文件夹移到它自己下面");
  return write(ctx, { type: "folder_moved", actor: ctx.actor, at: ctx.at, payload: { folder_id: folderId, parent_id: parentId } }, folderId);
}

/** 文件夹编号为空串表示“未分类”。 */
function folderExists(ctx: OpContext, folderId: string): boolean {
  return folderId === UNFILED || ctx.library.state.folders.has(folderId);
}

export const UNFILED = "";

/** 删文件夹：里面的笔记和子文件夹上移一级，什么都不会丢。 */
export function deleteFolder(ctx: OpContext, folderId: string): NoteResult {
  if (!ctx.library.state.folders.has(folderId)) return fail("NOT_FOUND", "文件夹不存在");
  return write(ctx, { type: "folder_deleted", actor: ctx.actor, at: ctx.at, payload: { folder_id: folderId } }, folderId);
}

export function createNote(ctx: OpContext, input: { folderId: string; title: string }): NoteResult {
  if (!folderExists(ctx, input.folderId)) return fail("NOT_FOUND", "文件夹不存在");
  const id = `note${ctx.library.ledger.nextCounter("seq.note")}`;
  return write(ctx, { type: "note_created", actor: ctx.actor, at: ctx.at, payload: { note_id: id, folder_id: input.folderId, title: input.title } }, id);
}

/** 保存带“基于第几版”；两处同时改了同一篇，后保存的收到冲突提示，不静默覆盖（I4）。 */
export function saveNote(ctx: OpContext, input: { noteId: string; baseRev: number; blocks: unknown[]; title?: string }): NoteResult {
  const note = ctx.library.state.notes.get(input.noteId);
  if (note === undefined) return fail("NOT_FOUND", "笔记不存在");
  if (note.rev !== input.baseRev) return fail("STALE_READ", `笔记已被改过（当前第 ${note.rev} 版，你基于第 ${input.baseRev} 版）`);
  return write(ctx, { type: "note_saved", actor: ctx.actor, at: ctx.at, payload: { note_id: input.noteId, base_rev: input.baseRev, blocks: input.blocks, ...(input.title === undefined ? {} : { title: input.title }) } }, input.noteId);
}

export function moveNote(ctx: OpContext, noteId: string, folderId: string): NoteResult {
  if (!ctx.library.state.notes.has(noteId) || !folderExists(ctx, folderId)) return fail("NOT_FOUND", "笔记或文件夹不存在");
  return write(ctx, { type: "note_moved", actor: ctx.actor, at: ctx.at, payload: { note_id: noteId, folder_id: folderId } }, noteId);
}

/** 回收站（不做真正删除）。 */
export function trashNote(ctx: OpContext, noteId: string, trashed: boolean): NoteResult {
  const note = ctx.library.state.notes.get(noteId);
  if (note === undefined) return fail("NOT_FOUND", "笔记不存在");
  if (note.trashed === trashed) return { ok: true, id: noteId };
  return write(ctx, { type: trashed ? "note_trashed" : "note_restored", actor: ctx.actor, at: ctx.at, payload: { note_id: noteId } }, noteId);
}
