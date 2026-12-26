import { useLayoutEffect, useRef } from "react"
import { toast } from "sonner"
import type { Folder } from "@/data/types"
import { seedNote, hasLocalDraft } from "@/lib/noteSessions"
import type { NoteDraft } from "@/lib/noteSave"
import { op, reasonOf } from "@/lib/api"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"

// 文件夹的完整路径（从顶层到它自己）
export function folderPath(folders: Folder[], id: string | null) {
  const out: Folder[] = []
  let cur = folders.find((f) => f.id === id)
  while (cur) {
    out.unshift(cur)
    cur = folders.find((f) => f.id === cur!.parent)
  }
  return out
}

export const folderLabel = (folders: Folder[], id: string | null) => folderPath(folders, id).map((f) => f.name).join(" / ") || "最上级"

/** 这个文件夹和它下面的所有文件夹（移动文件夹时不能移进这些里面）。 */
export function folderAndDescendants(folders: Folder[], id: string): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) {
      if (f.parent && out.has(f.parent) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
    }
  }
  return out
}

// 笔记和文件夹的增删改，目录栏和内容区共用。全部写到服务，写完立刻重取。
// “选中的文件夹”决定新建放在哪：点文件夹选中它；打开笔记时选中笔记所在的文件夹；什么都没选就是最上级。
export function useNotes() {
  const { notes, folders, refresh } = useData()
  const { currentNote, setCurrentNote, noteFolder, setNoteFolder, notebook, setDrawerOpen } = useUi()
  const note = notes.find((n) => n.id === currentNote)
  const target = noteFolder !== null && folders.some((f) => f.id === noteFolder) ? noteFolder : null
  const creating = useRef<{ folderId: string | null; title: string; blocks?: unknown[]; key: string; busy: boolean; open: boolean } | null>(null)
  useLayoutEffect(() => () => {
    // 等待期间已切页时，迟到的新建结果不能把用户拉回去。
    if (creating.current) creating.current.open = false
  }, [currentNote])

  const run = async (name: string, input: Record<string, unknown>) => {
    const result = await op<{ ok: boolean; id: string }>(name, input)
    if (!result.ok) {
      toast.error(reasonOf(result))
      return null
    }
    await refresh()
    return result.result
  }

  const open = (id: string | undefined) => {
    setCurrentNote(id)
    const opened = notes.find((n) => n.id === id)
    if (opened) setNoteFolder(opened.folderId)
  }
  const create = async (folderId: string | null = target, draft?: NoteDraft, onConfirmed?: () => void) => {
    // 同一入口重试未确认的创建时沿用编号。确认后的下一次创建即使同名也独立。
    const title = draft?.title ?? ""
    const last = creating.current
    if (last?.busy) return false
    const blocks = draft?.blocks
    const retry = last && last.folderId === folderId && last.title === title &&
      (last.blocks === blocks || JSON.stringify(last.blocks) === JSON.stringify(blocks))
    const key = retry ? last.key : crypto.randomUUID()
    const request = { folderId, title, blocks, key, busy: true, open: true }
    creating.current = request
    try {
      const result = await op<{ id: string; request_id?: string; rev?: number }>("note_create", {
        folder_id: folderId ?? "", title, blocks, request_id: key,
      })
      if (!result.ok || !result.result?.id || (result.result.request_id && result.result.request_id !== key)) {
        toast.error(result.ok ? "新建回执与请求不符，请重试" : reasonOf(result))
        return false
      }
      const { id, rev } = result.result
      // 旧后台只创建标题。新后台已在同一事务内保存初始内容，重放回执也不重复写。
      if (blocks?.length && !rev && !await seedNote(id, title, blocks)) {
        toast.error("这篇笔记已有本地修改，已保留你的草稿，未写入初始内容")
      }
      // 写入已确认。列表刷新可能还要等，不能让它延长表单的离开提醒。
      onConfirmed?.()
      await refresh()
      creating.current = null
      if (request.open) {
        setCurrentNote(id)
        setNoteFolder(folderId)
      }
      return true
    } finally {
      request.busy = false
    }
  }
  const show = (view: "all" | "tasks" | "trash") => {
    setDrawerOpen(false)
    notebook.setView(view)
  }
  const compose = (mode: "templates" | "import" | "copy") => {
    setDrawerOpen(false)
    notebook.setComposer(mode)
  }
  const createFolder = async (parent: string | null = target) => {
    const created = await run("folder_create", { name: "新文件夹", parent_id: parent })
    if (created) setNoteFolder(created.id)
    return created?.id
  }
  const renameFolder = (id: string, name: string) => void run("folder_rename", { folder_id: id, name })
  const moveFolder = async (id: string, parent: string | null) => {
    if (await run("folder_move", { folder_id: id, parent_id: parent })) toast.success(`已移到“${folderLabel(folders, parent)}”`)
  }
  const deleteFolder = async (id: string) => {
    const name = folders.find((f) => f.id === id)?.name ?? ""
    if (await run("folder_delete", { folder_id: id })) {
      if (target === id) setNoteFolder(null)
      toast(`已删除文件夹“${name}”，里面的内容移到了上一级`)
    }
  }
  const moveNote = async (noteId: string, folderId: string | null) => {
    if (await run("note_move", { note_id: noteId, folder_id: folderId ?? "" })) toast.success(`已移到“${folderLabel(folders, folderId)}”`)
  }
  const restore = async (noteId: string) => {
    if (!await run("note_trash", { note_id: noteId, restore: true })) return false
    toast.success("已恢复笔记")
    return true
  }
  const trashNote = async (noteId: string) => {
    const item = notes.find(n => n.id === noteId)
    if (!item || hasLocalDraft(noteId, item.rev)) { toast.error("请先保存当前修改，再移到回收站"); return }
    if (await run("note_trash", { note_id: noteId })) {
      notebook.close(noteId)
      toast("已移到回收站", { action: { label: "撤销", onClick: () => { void restore(noteId) } } })
    }
  }

  return {
    notes, folders, note, target, selectFolder: setNoteFolder,
    open, show, compose, restore, create, createFolder, renameFolder, moveFolder, deleteFolder, moveNote, trashNote,
  }
}
