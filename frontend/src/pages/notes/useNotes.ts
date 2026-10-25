import { toast } from "sonner"
import type { Folder } from "@/data/sample"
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

// 笔记的增删改操作，目录栏和内容区共用
export function useNotes() {
  const { notes, setNotes, folders, setFolders } = useData()
  const { currentNote, setCurrentNote } = useUi()
  const note = notes.find((n) => n.id === currentNote)

  const create = (folderId: string | null) => {
    const id = "n" + Date.now()
    setNotes((ns) => [{ id, title: "", updated: "刚刚", folderId, blocks: [] }, ...ns])
    setCurrentNote(id)
  }
  const createFolder = (parent: string | null) => setFolders((fs) => [...fs, { id: "f" + Date.now(), name: "新文件夹", parent }])
  const renameFolder = (id: string, name: string) => setFolders((fs) => fs.map((f) => (f.id === id ? { ...f, name } : f)))
  const moveTo = (folderId: string | null) => {
    if (!note) return
    setNotes((ns) => ns.map((n) => (n.id === note.id ? { ...n, folderId } : n)))
    toast.success(`已移到“${folderLabel(folders, folderId)}”`)
  }
  const remove = () => {
    if (!note) return
    setNotes((ns) => ns.filter((n) => n.id !== note.id))
    setCurrentNote(undefined)
    toast("已移到回收站")
  }

  return { notes, folders, note, open: setCurrentNote, create, createFolder, renameFolder, moveTo, remove }
}
