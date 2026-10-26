import { FilePlus, FolderPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { BAR, CollapseButton, FOOT } from "@/components/PaneButtons"
import { cn } from "@/lib/utils"
import { FolderTree, NoteRow } from "@/pages/notes/FolderTree"
import { useNotes } from "@/pages/notes/useNotes"

// 笔记页的目录栏：顶部只有标题和收起；中间是最近和文件夹；新建放在底部
export function NotesPane() {
  const { notes, folders, note, open, create, createFolder, renameFolder } = useNotes()
  return (
    <div className="flex min-h-0 w-full flex-col">
      <div className={cn("flex items-center gap-1 px-3", BAR)}>
        <span className="flex-1 pl-1 text-list font-semibold">全部笔记</span>
        <CollapseButton />
      </div>
      <nav className="min-h-0 flex-1 overflow-auto p-2">
        <div className="px-2 pt-1 pb-1 text-badge text-muted-foreground">最近</div>
        {notes.slice(0, 3).map((n) => (
          <NoteRow key={n.id} note={n} active={n.id === note?.id} onOpen={open} />
        ))}
        <div className="px-2 pt-4 pb-1 text-badge text-muted-foreground">文件夹</div>
        <FolderTree parent={null} depth={0} folders={folders} notes={notes} current={note?.id} onOpen={open} onNewNote={create} onNewFolder={createFolder} onRename={renameFolder} />
      </nav>
      <div className={cn("flex gap-1 px-2", FOOT)}>
        <Button variant="ghost" size="sm" className="flex-1 justify-start text-muted-foreground hover:text-foreground" onClick={() => create(null)}>
          <FilePlus className="size-4" />新建笔记
        </Button>
        <Button variant="ghost" size="sm" className="flex-1 justify-start text-muted-foreground hover:text-foreground" onClick={() => createFolder(null)}>
          <FolderPlus className="size-4" />新建文件夹
        </Button>
      </div>
    </div>
  )
}
