import { toast } from "sonner"
import { op } from "./api"
import { createNoteSaver, type NoteDraft, type NoteSaveStatus } from "./noteSave"
import type { Note } from "@/data/types"

// 快速切回笔记时，服务的快照可能还没追上刚才的保存。沿用原来的保存队列和草稿，
// 直到服务确认该版本。只在内存里留草稿，切换页面不会丢失失败或冲突状态。
const pending = new Map<string, ReturnType<typeof session>>()
function dirtyFlag() {
  document.documentElement.toggleAttribute("data-note-pending",
    [...pending.values()].some(s => s.status.state !== "saved"))
}

function session(note: Note) {
  const listeners = new Set<() => void>()
  let typing = false
  const state = {
    revision: note.rev,
    draft: { title: note.title, blocks: note.blocks } as NoteDraft,
    status: { state: "saved" } as NoteSaveStatus,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    snapshot: () => state.status,
    mark() {
      if (typing) return
      typing = true
      pending.set(note.id, state)
      if (state.status.state !== "conflict") publish({ state: "saving" })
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
      dirtyFlag()
    },
  }
  function publish(status: NoteSaveStatus) {
    if (typing && status.state === "saved") return
    if (state.status.state === status.state && state.status.reason === status.reason) return
    state.status = status
    dirtyFlag()
    listeners.forEach(fn => fn())
    if (status.state === "error" || status.state === "conflict") {
      toast.error("“" + (state.draft.title || "无标题笔记") + "”未保存，草稿仍在此窗口。请打开笔记处理。")
    }
  }
  const saver = createNoteSaver(note.rev, async (revision, draft) => {
    const result = await op("note_save", { note_id: note.id, base_rev: revision, title: draft.title, blocks: draft.blocks })
    if (result.ok) state.revision = revision + 1
    return result
  }, publish)
  return state
}
export const noteSession = (note: Note) => pending.get(note.id) ?? session(note)
export function hasLocalDraft(id: string, revision: number) {
  const current = pending.get(id)
  return !!current && (current.status.state !== "saved" || current.revision > revision)
}

// 新建接口只接受标题。正文沿用编辑器的串行保存和冲突提示，网络失败时保留可重试草稿。
export function seedNote(id: string, title: string, blocks: unknown[]) {
  const fresh = session({ id, title, rev: 0, folderId: null, blocks: [], updated: "" })
  fresh.mark()
  fresh.capture({ title, blocks })
  return fresh.flush()
}

export function releaseSaved(notes: Note[]) {
  if (!pending.size) return
  const versions = new Map(notes.map(n => [n.id, n.rev]))
  for (const [id, s] of pending) {
    if (s.status.state === "saved" && (versions.get(id) ?? Infinity) >= s.revision) pending.delete(id)
  }
}

window.addEventListener("beforeunload", event => {
  if (document.documentElement.hasAttribute("data-note-pending")) {
    event.preventDefault()
    event.returnValue = true
  }
})
