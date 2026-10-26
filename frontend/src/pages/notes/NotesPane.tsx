import { useState } from "react"
import { FilePlus, FolderPlus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { BAR, CollapseButton, FOOT } from "@/components/PaneButtons"
import type { Folder } from "@/data/types"
import { cn } from "@/lib/utils"
import { acceptsDrag, FolderTree, NoteRow, readDrag, type Dragged, type TreeActions } from "@/pages/notes/FolderTree"
import { folderAndDescendants, folderLabel, useNotes } from "@/pages/notes/useNotes"

const iconButton = "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"

// 笔记页的目录栏：顶部是新建；中间是最近和文件夹树；底部写明“新建会放到哪”
export function NotesPane() {
  const n = useNotes()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<Folder | null>(null)
  const [dropTop, setDropTop] = useState(false)

  const newFolder = async (parent: string | null) => {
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
    onNewNote: (folderId) => void n.create(folderId),
    onNewFolder: (parent) => void newFolder(parent),
    onRename: n.renameFolder,
    onDeleteFolder: setDeleting,
    onMoveFolder: (id, parent) => void n.moveFolder(id, parent),
    onMoveNote: (id, folderId) => void n.moveNote(id, folderId),
    onTrashNote: (id) => void n.trashNote(id),
    onDrop: drop,
  }

  const inside = deleting
    ? { notes: n.notes.filter((x) => x.folderId === deleting.id).length, folders: n.folders.filter((f) => f.parent === deleting.id).length }
    : null

  return (
    <div className="flex min-h-0 w-full flex-col">
      <div className={cn("flex items-center gap-1 px-3", BAR)}>
        <button className="flex-1 truncate pl-1 text-left text-list font-semibold" onClick={() => n.selectFolder(null)} title="回到最上级">全部笔记</button>
        <button className={iconButton} title={`新建笔记（放到：${folderLabel(n.folders, n.target)}）`} aria-label="新建笔记" onClick={() => void n.create()}>
          <FilePlus className="size-4" />
        </button>
        <button className={iconButton} title={`新建文件夹（放到：${folderLabel(n.folders, n.target)}）`} aria-label="新建文件夹" onClick={() => void newFolder(n.target)}>
          <FolderPlus className="size-4" />
        </button>
        <CollapseButton />
      </div>

      {/* 点空白处取消选中文件夹 */}
      <nav className="min-h-0 flex-1 overflow-auto p-2" onClick={(e) => e.target === e.currentTarget && n.selectFolder(null)}>
        <div className="px-2 pt-1 pb-1 text-badge text-muted-foreground">最近</div>
        {n.notes.slice(0, 3).map((x) => (
          <NoteRow key={x.id} note={x} a={actions} />
        ))}
        <div
          className={cn("mt-3 rounded-md px-2 pt-1 pb-1 text-badge text-muted-foreground", dropTop && "ring-2 ring-primary/50")}
          title="把笔记或文件夹拖到这里，移到最上级"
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
          文件夹
        </div>
        <FolderTree parent={null} depth={0} a={actions} />
      </nav>

      <div className={cn("flex gap-2 px-4 text-meta text-muted-foreground", FOOT)}>
        <span className="min-w-0 flex-1 truncate">新建到：<span className="text-foreground">{folderLabel(n.folders, n.target)}</span></span>
        {n.target !== null && (
          <button className="grid size-6 place-items-center rounded hover:bg-muted hover:text-foreground" title="改成新建到最上级" aria-label="改成新建到最上级" onClick={() => n.selectFolder(null)}>
            <X className="size-3.5" />
          </button>
        )}
      </div>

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
