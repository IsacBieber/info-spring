import { useState } from "react"
import { FolderPlus, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { BAR, CollapseButton } from "@/components/PaneButtons"
import type { Folder } from "@/data/types"
import { cn } from "@/lib/utils"
import { acceptsDrag, FolderTree, NoteRow, readDrag, type Dragged, type TreeActions } from "@/pages/notes/FolderTree"
import { folderAndDescendants, folderLabel, useNotes } from "@/pages/notes/useNotes"

// 笔记页的目录栏：顶部一个“新建笔记”（建在选中的文件夹里，没选就是最上级）；下面是最近和整棵树。
// 文件夹的新建、改名、移动、删除都在行的“⋯”或右键菜单里；笔记和文件夹都能拖。
export function NotesPane() {
  const n = useNotes()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Folder | null>(null)
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const [dropTop, setDropTop] = useState(false)

  const expand = (id: string | null) => id !== null && setClosed((c) => ({ ...c, [id]: false }))
  const newNote = (folderId: string | null) => {
    expand(folderId)
    void n.create(folderId)
  }
  const newFolder = async (parent: string | null) => {
    expand(parent)
    const id = await n.createFolder(parent)
    if (id) setRenaming(id) // 建好直接改名
  }
  const drop = (item: Dragged, folderId: string | null) => {
    if (item.kind === "note") {
      if (n.notes.find((x) => x.id === item.id)?.folderId !== folderId) void n.moveNote(item.id, folderId)
      return
    }
    // 文件夹不能拖进自己或自己下面的文件夹
    if (folderId !== null && folderAndDescendants(n.folders, item.id).has(folderId)) return
    if (n.folders.find((f) => f.id === item.id)?.parent !== folderId) void n.moveFolder(item.id, folderId)
  }

  const actions: TreeActions = {
    folders: n.folders,
    notes: n.notes,
    currentNote: n.note?.id,
    selectedFolder: n.target,
    renaming,
    setRenaming,
    onOpen: n.open,
    onSelectFolder: n.selectFolder,
    onNewNote: newNote,
    onNewFolder: (parent) => void newFolder(parent),
    onRename: n.renameFolder,
    onDeleteFolder: setDeleting,
    onMoveFolder: (id, parent) => void n.moveFolder(id, parent),
    onMoveNote: (id, folderId) => void n.moveNote(id, folderId),
    onTrashNote: (id) => void n.trashNote(id),
    onDrop: drop,
    isOpen: (id) => !closed[id],
    setOpen: (id, open) => setClosed((c) => ({ ...c, [id]: !open })),
  }

  const inside = deleting
    ? { notes: n.notes.filter((x) => x.folderId === deleting.id).length, folders: n.folders.filter((f) => f.parent === deleting.id).length }
    : null

  return (
    <div className="flex min-h-0 w-full flex-col">
      {/* 标题也是“最上级”：点它取消选中文件夹；把笔记或文件夹拖到这里就移到最上级 */}
      <div
        className={cn("flex items-center gap-1 px-3", BAR, dropTop && "bg-accent")}
        onDragOver={(e) => {
          if (!acceptsDrag(e)) return
          e.preventDefault()
          setDropTop(true)
        }}
        onDragLeave={() => setDropTop(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDropTop(false)
          const item = readDrag(e)
          if (item) drop(item, null)
        }}
      >
        <button className="flex-1 truncate pl-1 text-left text-list font-semibold" onClick={() => n.selectFolder(null)} title="回到最上级（也可以把笔记拖到这里）">
          全部笔记
        </button>
        <CollapseButton />
      </div>

      <div className="px-2 pt-2">
        <Button variant="outline" className="w-full justify-start" onClick={() => newNote(n.target)} title={`建在：${folderLabel(n.folders, n.target)}`}>
          <Plus className="size-4" />新建笔记
        </Button>
      </div>

      {/* 点空白处取消选中文件夹 */}
      <nav className="min-h-0 flex-1 overflow-auto p-2" onClick={(e) => e.target === e.currentTarget && n.selectFolder(null)}>
        {n.notes.length > 0 && (
          <>
            <div className="px-2 pt-1 pb-1 text-badge text-muted-foreground">最近</div>
            {n.notes.slice(0, 3).map((x) => (
              <NoteRow key={x.id} note={x} a={actions} />
            ))}
            <div className="mx-2 my-2 border-t" />
          </>
        )}
        <FolderTree parent={null} depth={0} a={actions} />
        <button
          className="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-[5px] text-left text-list text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => void newFolder(null)}
        >
          <FolderPlus className="size-4" />新建文件夹
        </button>
      </nav>

      <Dialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除文件夹“{deleting?.name}”？</DialogTitle>
            <DialogDescription>
              {inside && inside.notes + inside.folders > 0
                ? `里面的 ${[inside.notes ? `${inside.notes} 篇笔记` : "", inside.folders ? `${inside.folders} 个子文件夹` : ""].filter(Boolean).join("和")}会移到“${folderLabel(n.folders, deleting?.parent ?? null)}”，不会删掉。`
                : "这个文件夹是空的。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>取消</Button>
            <Button variant="destructive" onClick={() => { if (deleting) void n.deleteFolder(deleting.id); setDeleting(null) }}>删除</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
