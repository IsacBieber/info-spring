import { useState } from "react"
import { MoreHorizontal, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { BAR, ExpandButton } from "@/components/PaneButtons"
import { cn } from "@/lib/utils"
import { NoteEditor } from "@/pages/notes/NoteEditor"
import { IconButton, Toolbar, type Ed } from "@/pages/notes/Toolbar"
import { Welcome } from "@/pages/notes/Welcome"
import { folderLabel, folderPath, useNotes } from "@/pages/notes/useNotes"

// 笔记页的内容区：顶部一行格式按钮和更多操作，下面是纸面；没有打开笔记时显示启动页
export function NotesMain() {
  const { folders, note, create, moveTo, remove } = useNotes()
  const [editor, setEditor] = useState<Ed | null>(null)

  return (
    <div className="flex h-full flex-col bg-card">
      <header className={cn("flex items-center gap-1 px-3", BAR)}>
        <ExpandButton />
        <div className="min-w-0 flex-1 overflow-x-auto">{editor && note && <Toolbar editor={editor} />}</div>
        {note && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="更多操作" title="更多操作"><MoreHorizontal className="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>移动到文件夹</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem onClick={() => moveTo(null)}>最上级</DropdownMenuItem>
                  {folders.map((f) => (
                    <DropdownMenuItem key={f.id} onClick={() => moveTo(f.id)}>{folderLabel(folders, f.id)}</DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive" onClick={remove}>移到回收站</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <IconButton label="新建笔记" onClick={() => void create()}><Plus className="size-4" /></IconButton>
      </header>

      {/* 只竖向滚：调宽度的把手伸出纸面边缘，横向滚动条会把底栏顶高，和目录栏底线错开 */}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        {note ? (
          <NoteEditor key={note.id} id={note.id} path={folderPath(folders, note.folderId).map((f) => f.name)} onReady={setEditor} />
        ) : (
          <Welcome onNew={() => void create()} />
        )}
      </div>
    </div>
  )
}
