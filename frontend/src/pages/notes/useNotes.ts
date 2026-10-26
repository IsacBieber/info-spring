import { toast } from "sonner"
import type { Folder } from "@/data/types"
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
  const { currentNote, setCurrentNote, noteFolder, setNoteFolder } = useUi()
  const note = notes.find((n) => n.id === currentNote)
  const target = noteFolder !== null && folders.some((f) => f.id === noteFolder) ? noteFolder : null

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
  const create = async (folderId: string | null = target) => {
    const created = await run("note_create", { folder_id: folderId ?? "", title: "" })
    if (created) {
      setCurrentNote(created.id)
      setNoteFolder(folderId)
    }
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
  const trashNote = async (noteId: string) => {
    if (await run("note_trash", { note_id: noteId })) {
      if (noteId === currentNote) setCurrentNote(undefined)
      toast("已移到回收站")
    }
  }

  return {
    notes, folders, note, target, selectFolder: setNoteFolder,
    open, create, createFolder, renameFolder, moveFolder, deleteFolder, moveNote, trashNote,
    moveTo: (folderId: string | null) => note && moveNote(note.id, folderId),
    remove: () => note && trashNote(note.id),
  }
}
