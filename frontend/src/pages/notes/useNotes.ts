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

export const folderLabel = (folders: Folder[], id: string | null) => folderPath(folders, id).map((f) => f.name).join(" / ") || "未分类"

// 笔记的增删改操作，目录栏和内容区共用。全部写到服务，写完立刻重取。
export function useNotes() {
  const { notes, folders, refresh } = useData()
  const { currentNote, setCurrentNote } = useUi()
  const note = notes.find((n) => n.id === currentNote)

  const run = async (name: string, input: Record<string, unknown>) => {
    const result = await op<{ ok: boolean; id: string }>(name, input)
    if (!result.ok) {
      toast.error(reasonOf(result))
      return null
    }
    await refresh()
    return result.result
  }

  const create = async (folderId: string | null) => {
    const created = await run("note_create", { folder_id: folderId ?? "", title: "" })
    if (created) setCurrentNote(created.id)
  }
  const createFolder = (parent: string | null) => void run("folder_create", { name: "新文件夹", parent_id: parent })
  const renameFolder = (id: string, name: string) => void run("folder_rename", { folder_id: id, name })
  const moveTo = async (folderId: string | null) => {
    if (!note) return
    if (await run("note_move", { note_id: note.id, folder_id: folderId ?? "" })) toast.success(`已移到“${folderLabel(folders, folderId)}”`)
  }
  const remove = async () => {
    if (!note) return
    if (await run("note_trash", { note_id: note.id })) {
      setCurrentNote(undefined)
      toast("已移到回收站")
    }
  }

  return { notes, folders, note, open: setCurrentNote, create, createFolder, renameFolder, moveTo, remove }
}
