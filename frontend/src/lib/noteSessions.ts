import { op } from "./api"
import { protectChanges } from "./leaveGuard"
import { createNoteSaver, createNoteWriter, type NoteDraft, type NoteSaveStatus } from "./noteSave"
import type { Note } from "@/data/types"

// 快速切回笔记时，服务的快照可能还没追上刚才的保存。沿用原来的保存队列和草稿，
// 直到服务确认该版本。只在内存里留草稿，切换页面不会丢失失败或冲突状态。
const pending = new Map<string, ReturnType<typeof session>>()
const observers = new Set<() => void>()
export function subscribeDrafts(notify: () => void) {
  observers.add(notify)
  return () => { observers.delete(notify) }
}

// 只向提醒组件提供笔记编号。当前编辑器自己显示状态，优先提示需要处理的其他草稿。
export function otherDraft(current?: string) {
  let saving: string | undefined
  for (const [id, s] of pending) {
    if (id === current || s.status.state === "saved") continue
    if (s.status.state === "error" || s.status.state === "conflict") return id
    saving ??= id
  }
  return saving
}

function session(note: Note) {
  const listeners = new Set<() => void>()
  let release: (() => void) | undefined
  let typing = false
  let savedAt = note.savedAt
  const state = {
    revision: note.rev,
    draft: { title: note.title, blocks: note.blocks } as NoteDraft,
    status: { state: "saved", savedAt } as NoteSaveStatus,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    snapshot: () => state.status,
    mark() {
      if (typing) return
      typing = true
      pending.set(note.id, state)
      release ??= protectChanges("note")
      if (state.status.state !== "conflict") publish({ state: "pending" })
    },
    capture(draft: NoteDraft) {
      if (!typing) return false
      typing = false
      state.draft = draft
      saver.update(draft)
      return true
    },
    flush: () => saver.flush(),
    discard() {
      pending.delete(note.id)
      release?.()
      release = undefined
      observers.forEach(notify => notify())
    },
  }
  function publish(status: NoteSaveStatus) {
    // 旧版本的回执可能与新输入交错，不能把尚未发出的草稿显示成已保存。
    if (typing && status.state === "saved") status = { state: "pending" }
    if (state.status.state === status.state && state.status.reason === status.reason && state.status.savedAt === savedAt) return
    state.status = { ...status, savedAt }
    if (status.state === "saved") {
      release?.()
      release = undefined
    }
    listeners.forEach(fn => fn())
    observers.forEach(notify => notify())
  }
  const writer = createNoteWriter(note.id, input => op("note_save", input), (revision, at) => {
    state.revision = revision
    savedAt = at
  })
  const saver = createNoteSaver(note.rev, writer, publish)
  return state
}
export const noteSession = (note: Note) => pending.get(note.id) ?? session(note)
export function hasLocalDraft(id: string, revision: number) {
  const current = pending.get(id)
  return !!current && (current.status.state !== "saved" || current.revision > revision)
}

// 兼容只接受标题的旧后台。正文沿用编辑器的串行保存和冲突提示。
export async function seedNote(id: string, title: string, blocks: unknown[]) {
  // 创建回执可能晚于用户打开这篇新笔记并开始输入。不能用模板替换其会话。
  if (pending.has(id)) return false
  const fresh = session({ id, title, rev: 0, folderId: null, blocks: [], updated: "" })
  fresh.mark()
  fresh.capture({ title, blocks })
  await fresh.flush()
  return true
}

export function releaseSaved(notes: Note[]) {
  if (!pending.size) return
  const versions = new Map(notes.map(n => [n.id, n.rev]))
  for (const [id, s] of pending) {
    if (s.status.state === "saved" && (versions.get(id) ?? Infinity) >= s.revision) pending.delete(id)
  }
}
