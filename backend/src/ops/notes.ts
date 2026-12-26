/**
 * 笔记与文件夹（事件与派生值 2.4、3.6）。笔记不是记录：不进变化矩阵，块内容原样存，纯文字由程序从块转出。
 * 只有你在网页上写笔记；Agent 只读（note 工具）。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { requestFingerprint } from "../../../shared/text";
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

type NoteReceipt = { ok: true; id: string; saved_at: string; rev: number; request_id: string };
export type NoteResult =
  | { readonly ok: true; readonly id: string; readonly saved_at?: string; readonly rev?: number; readonly request_id?: string }
  | { readonly ok: false; readonly error: { readonly code: string; readonly reason: string }; readonly confirmed?: NoteReceipt };

function write(ctx: OpContext, event: NewEvent, id: string, initialBlocks?: unknown[]): NoteResult {
  const events = [event];
  // 带正文的新建仍使用原来的两个事件，但在同一事务里完成，不暴露可被抢先编辑的空白版本。
  if (event.type === "note_created" && initialBlocks?.length) {
    events.push({ type: "note_saved", actor: event.actor, at: event.at, payload: { note_id: id, base_rev: 0, blocks: initialBlocks } });
  }
  ctx.library.write(events);
  if (event.type === "note_saved" || event.type === "note_created") {
    const note = ctx.library.state.notes.get(id)!;
    return { ok: true, id, saved_at: event.at, rev: note.rev };
  }
  return { ok: true, id };
}

function fail(code: string, reason: string): NoteResult {
  return { ok: false, error: { code, reason } };
}

/** 网页重试只认本次请求的持久回执。回执和事件一起提交，不在响应表里重复存笔记内容。 */
function withReceipt(
  ctx: OpContext, kind: "create" | "save", input: { requestId?: unknown; noteId?: string; baseRev?: number },
  run: () => NoteResult,
): NoteResult {
  const { requestId } = input;
  if (requestId === undefined) return run();
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/u.test(requestId)) return fail("FORMAT_INVALID", "笔记请求编号无效");
  const key = "web:note:" + kind + ":" + requestId;
  const fingerprint = requestFingerprint({ kind, input });
  const cached = ctx.library.ledger.findResponse(key);
  if (cached) {
    const previous = JSON.parse(cached.result) as NoteReceipt;
    const note = ctx.library.state.notes.get(previous.id);
    if (previous.request_id !== requestId || (kind === "save" && (input.noteId !== previous.id || input.baseRev !== previous.rev - 1))) {
      return fail("IDEMPOTENCY_CONFLICT", "请求编号已用于另一笔操作");
    }
    if (!note || note.trashed) return fail("NOT_FOUND", "笔记不存在或已移到回收站");
    // 新建回执只用于定位原笔记，不得再次写入模板。保存回执还必须证明当前版本没变。
    if (kind === "save" && note.rev !== previous.rev) return fail("STALE_READ", "保存后笔记又有更新，请先核对最新版本");
    if (cached.fingerprint === fingerprint) return previous;
    // 只证明上一稿已送达。本次有新内容，仍须以已确认的版本重新提交。
    if (kind === "save") return { ok: false, error: { code: "IDEMPOTENCY_CONFLICT", reason: "上一稿已保存，请基于确认版本提交新稿" }, confirmed: previous };
    return fail("IDEMPOTENCY_CONFLICT", "同一创建请求不能用于不同的笔记");
  }
  return ctx.library.atomically(() => {
    const result = run();
    if (!result.ok) return result;
    const receipt: NoteReceipt = { ok: true, id: result.id, rev: result.rev!, saved_at: result.saved_at!, request_id: requestId };
    ctx.library.ledger.saveResponse(key, fingerprint, receipt, ctx.library.state.seq);
    return receipt;
  });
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

export function createNote(ctx: OpContext, input: { folderId: string; title: string; requestId?: unknown; blocks?: unknown[] }): NoteResult {
  return withReceipt(ctx, "create", input, () => {
    if (!folderExists(ctx, input.folderId)) return fail("NOT_FOUND", "文件夹不存在");
    const id = `note${ctx.library.ledger.nextCounter("seq.note")}`;
    return write(ctx, { type: "note_created", actor: ctx.actor, at: ctx.at, payload: { note_id: id, folder_id: input.folderId, title: input.title } }, id, input.blocks);
  });
}

/** 保存带“基于第几版”；两处同时改了同一篇，后保存的收到冲突提示，不静默覆盖（I4）。 */
export function saveNote(ctx: OpContext, input: { noteId: string; baseRev: number; blocks: unknown[]; title?: string; requestId?: unknown }): NoteResult {
  const note = ctx.library.state.notes.get(input.noteId);
  if (note === undefined) return fail("NOT_FOUND", "笔记不存在");
  if (note.trashed) return fail("NOT_FOUND", "笔记已移到回收站，请恢复后再保存");
  return withReceipt(ctx, "save", input, () => {
    if (note.rev !== input.baseRev) return fail("STALE_READ", `笔记已被改过（当前第 ${note.rev} 版，你基于第 ${input.baseRev} 版）`);
    return write(ctx, { type: "note_saved", actor: ctx.actor, at: ctx.at, payload: { note_id: input.noteId, base_rev: input.baseRev, blocks: input.blocks, ...(input.title === undefined ? {} : { title: input.title }) } }, input.noteId);
  });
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
