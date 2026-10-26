import { useState } from "react"
import { BAR, ExpandButton } from "@/components/PaneButtons"
import { cn } from "@/lib/utils"
import { NoteEditor } from "@/pages/notes/NoteEditor"
import { Toolbar, type Ed } from "@/pages/notes/Toolbar"
import { Welcome } from "@/pages/notes/Welcome"
import { folderPath, useNotes } from "@/pages/notes/useNotes"

// 笔记页的内容区：顶部一行格式按钮，下面是纸面；没有打开笔记时显示启动页。移动、删除在目录栏每行的“⋯”里
export function NotesMain() {
  const { folders, note, create } = useNotes()
  const [editor, setEditor] = useState<Ed | null>(null)

  return (
    <div className="flex h-full flex-col bg-card">
      <header className={cn("flex items-center gap-1 px-3", BAR)}>
        <ExpandButton />
        <div className="min-w-0 flex-1 overflow-x-auto">{editor && note && <Toolbar editor={editor} />}</div>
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
