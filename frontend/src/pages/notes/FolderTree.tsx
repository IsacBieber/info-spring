import { useState } from "react"
import { ChevronRight, FilePlus, Folder as FolderIcon, FolderPlus } from "lucide-react"
import type { Folder, Note } from "@/data/types"
import { cn } from "@/lib/utils"

const rowAction = "grid size-6 place-items-center rounded text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"

// 多级文件夹树：文件夹可改名、可在其中新建笔记或子文件夹
export function FolderTree({ parent, depth, folders, notes, current, onOpen, onNewNote, onNewFolder, onRename }: {
  parent: string | null
  depth: number
  folders: Folder[]
  notes: Note[]
  current?: string
  onOpen: (id: string) => void
  onNewNote: (folderId: string | null) => void
  onNewFolder: (parent: string | null) => void
  onRename: (id: string, name: string) => void
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const sub = folders.filter((f) => f.parent === parent)
  const here = notes.filter((n) => n.folderId === parent)

  return (
    <div>
      {sub.map((f) => {
        const isOpen = open[f.id] ?? true
        return (
          <div key={f.id}>
            <div className="group flex items-center gap-1 rounded-md pr-1 hover:bg-muted" style={{ paddingLeft: 4 + depth * 16 }}>
              <button className="grid size-5 place-items-center text-muted-foreground" onClick={() => setOpen((o) => ({ ...o, [f.id]: !isOpen }))} aria-label={isOpen ? "收起" : "展开"}>
                <ChevronRight className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
              </button>
              <FolderIcon className="size-4 shrink-0 text-muted-foreground" />
              <FolderName folder={f} onRename={onRename} />
              <button className={rowAction} title="在这里新建笔记" aria-label="在这里新建笔记" onClick={() => onNewNote(f.id)}>
                <FilePlus className="size-3.5" />
              </button>
              <button className={rowAction} title="新建子文件夹" aria-label="新建子文件夹" onClick={() => { onNewFolder(f.id); setOpen((o) => ({ ...o, [f.id]: true })) }}>
                <FolderPlus className="size-3.5" />
              </button>
            </div>
            {isOpen && (
              <FolderTree parent={f.id} depth={depth + 1} folders={folders} notes={notes} current={current} onOpen={onOpen} onNewNote={onNewNote} onNewFolder={onNewFolder} onRename={onRename} />
            )}
          </div>
        )
      })}
      {here.map((n) => (
        <NoteRow key={n.id} note={n} active={n.id === current} onOpen={onOpen} indent={4 + depth * 16 + 24} />
      ))}
    </div>
  )
}

export function NoteRow({ note, active, onOpen, indent = 8 }: { note: Note; active: boolean; onOpen: (id: string) => void; indent?: number }) {
  return (
    <button
      onClick={() => onOpen(note.id)}
      className={cn("flex w-full items-baseline justify-between gap-2 rounded-md py-[5px] pr-2 text-left text-list hover:bg-muted", active && "bg-accent")}
      style={{ paddingLeft: indent }}
    >
      <span className="truncate">{note.title || "无标题笔记"}</span>
      <time className="shrink-0 font-mono text-badge text-muted-foreground">{note.updated}</time>
    </button>
  )
}

// 文件夹名：边改边显示，离开输入框或按回车时才保存
function FolderName({ folder, onRename }: { folder: Folder; onRename: (id: string, name: string) => void }) {
  const [name, setName] = useState(folder.name)
  const commit = () => {
    const trimmed = name.trim()
    if (!trimmed) setName(folder.name)
    else if (trimmed !== folder.name) onRename(folder.id, trimmed)
  }
  return (
    <input
      aria-label="文件夹名称"
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className="min-w-0 flex-1 bg-transparent py-[5px] text-list outline-none"
    />
  )
}
