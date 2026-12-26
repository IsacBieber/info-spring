import { useRef, useState, type DragEvent, type ReactNode } from "react"
import { ChevronRight, FilePlus, Folder as FolderIcon, FolderPlus, MoreHorizontal, Pencil, Star, FileText, Trash2 } from "lucide-react"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent,
  DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { useNotebook } from "@/lib/notebook"
import { useNoteNameInput } from "@/lib/noteComposition"
import type { Folder, Note } from "@/data/types"
import { cn } from "@/lib/utils"
import { folderAndDescendants, folderLabel } from "@/pages/notes/useNotes"

// 拖拽：笔记、文件夹都能拖到文件夹上（移进去），或拖到“文件夹”标题上（移到最上级）
export type Dragged = { kind: "note" | "folder"; id: string }
const DRAG_TYPE = "application/x-info-spring"

export function dragStart(e: DragEvent, item: Dragged) {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item))
  e.dataTransfer.effectAllowed = "move"
}

export function readDrag(e: DragEvent): Dragged | null {
  try {
    return JSON.parse(e.dataTransfer.getData(DRAG_TYPE)) as Dragged
  } catch {
    return null
  }
}

/** 这一块能不能接住拖过来的东西（拖拽中只能看类型，看不到内容，所以先都接，放下时再判断）。 */
export function acceptsDrag(e: DragEvent): boolean {
  return e.dataTransfer.types.includes(DRAG_TYPE)
}

export type TreeActions = {
  notebook: ReturnType<typeof useNotebook>
  folders: Folder[]
  notes: Note[]
  currentNote?: string
  selectedFolder: string | null
  renaming: string | null
  setRenaming: (id: string | null) => void
  onOpen: (id: string) => void
  onSelectFolder: (id: string) => void
  onNewNote: (folderId: string) => void
  onNewFolder: (parent: string) => void
  onRename: (id: string, name: string) => void
  onDeleteFolder: (folder: Folder) => void
  onMoveFolder: (id: string, parent: string | null) => void
  onMoveNote: (id: string, folderId: string | null) => void
  onTrashNote: (id: string) => void
  onDrop: (item: Dragged, folderId: string | null) => void
  isOpen: (folderId: string) => boolean
  setOpen: (folderId: string, open: boolean) => void
}

const rowAction = "grid size-6 shrink-0 place-items-center rounded text-muted-foreground md:opacity-0 hover:bg-card hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"

// 多级文件夹树：点文件夹选中它（新建放到这里）；每行右边的“⋯”里有移动、改名、删除；可以拖拽
export function FolderTree({ parent, depth, a }: { parent: string | null; depth: number; a: TreeActions }) {
  const [dropOn, setDropOn] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const sub = a.folders.filter((f) => f.parent === parent)
  const here = a.notes.filter((n) => n.folderId === parent)

  return (
    <div>
      {sub.map((f) => {
        const isOpen = a.isOpen(f.id)
        const selected = a.selectedFolder === f.id
        return (
          <div key={f.id}>
            <div
              draggable={a.renaming !== f.id}
              onDragStart={(e) => dragStart(e, { kind: "folder", id: f.id })}
              onDragOver={(e) => {
                if (!acceptsDrag(e)) return
                e.preventDefault()
                setDropOn(f.id)
              }}
              onDragLeave={() => setDropOn((x) => (x === f.id ? null : x))}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setDropOn(null)
                const item = readDrag(e)
                if (item) {
                  a.onDrop(item, f.id)
                  a.setOpen(f.id, true)
                }
              }}
              onClick={() => a.onSelectFolder(f.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenuFor(f.id)
              }}
              className={cn(
                "group flex cursor-default items-center gap-1 rounded-md pr-1",
                selected ? "font-medium text-accent-foreground" : "hover:bg-muted",
                dropOn === f.id && "ring-2 ring-primary/50",
              )}
              style={{ paddingLeft: 4 + depth * 16 }}
            >
              <button
                className="grid size-5 shrink-0 place-items-center text-muted-foreground"
                onClick={(e) => {
                  e.stopPropagation()
                  a.setOpen(f.id, !isOpen)
                }}
                aria-label={isOpen ? "收起" : "展开"}
              >
                <ChevronRight className={cn("size-3.5 transition-transform", isOpen && "rotate-90")} />
              </button>
              <FolderIcon className={cn("size-4 shrink-0", selected ? "fill-primary/10 text-primary" : "text-muted-foreground")} />
              {a.renaming === f.id ? (
                <FolderName folder={f} onDone={(name) => { a.setRenaming(null); if (name) a.onRename(f.id, name) }} />
              ) : (
                <span className="min-w-0 flex-1 truncate py-[5px] text-list" onDoubleClick={() => a.setRenaming(f.id)}>{f.name}</span>
              )}
              <RowMenu label={`“${f.name}”的操作`} open={menuFor === f.id} setOpen={(o) => setMenuFor(o ? f.id : null)}>
                <DropdownMenuItem onClick={() => a.onNewNote(f.id)}><FilePlus />在这里新建笔记</DropdownMenuItem>
                <DropdownMenuItem onClick={() => a.onNewFolder(f.id)}><FolderPlus />新建子文件夹</DropdownMenuItem>
                <DropdownMenuItem onClick={() => a.setRenaming(f.id)}><Pencil />重命名</DropdownMenuItem>
                <MoveToMenu folders={a.folders} exclude={folderAndDescendants(a.folders, f.id)} current={f.parent} onPick={(to) => a.onMoveFolder(f.id, to)} />
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive" onClick={() => a.onDeleteFolder(f)}><Trash2 />删除文件夹</DropdownMenuItem>
              </RowMenu>
            </div>
            {isOpen && <FolderTree parent={f.id} depth={depth + 1} a={a} />}
          </div>
        )
      })}
      {here.map((n) => (
        <NoteRow key={n.id} note={n} a={a} indent={4 + depth * 16 + 24} />
      ))}
    </div>
  )
}

export function NoteRow({ note, a, indent = 8, pinned }: { note: Note; a: TreeActions; indent?: number; pinned?: boolean }) {
  const [menu, setMenu] = useState(false)
  return (
    <div
      onDragOver={e => { if (pinned && acceptsDrag(e)) e.preventDefault() }}
      onDrop={e => {
        if (!pinned) return
        const item = readDrag(e)
        if (item?.kind !== "note") return
        e.preventDefault()
        if (a.notebook.pins.includes(item.id)) a.notebook.move("pins", item.id, note.id)
        else a.notebook.togglePin(item.id)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenu(true)
      }}
      draggable
      onDragStart={(e) => dragStart(e, { kind: "note", id: note.id })}
      className={cn("group my-0.5 flex items-center gap-1 rounded-lg pr-1", note.id === a.currentNote ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted")}
      style={{ paddingLeft: indent }}
    >
      <button onClick={() => a.onOpen(note.id)} title={note.title || "无标题笔记"} className="flex min-w-0 flex-1 items-center gap-2 py-[6px] text-left text-list">
        {a.notebook.pins.includes(note.id) ? <Star className="size-3.5 shrink-0 fill-primary text-primary"/> : <FileText className={cn("size-4 shrink-0", note.id === a.currentNote ? "text-primary" : "text-muted-foreground/80")}/>}
        <span className="truncate">{note.title || "无标题笔记"}</span>
      </button>
      <RowMenu label={`“${note.title || "无标题笔记"}”的操作`} open={menu} setOpen={setMenu}>
        <DropdownMenuItem onClick={() => a.notebook.togglePin(note.id)}><Star />{a.notebook.pins.includes(note.id) ? "取消置顶" : "置顶收藏"}</DropdownMenuItem>
        <MoveToMenu folders={a.folders} exclude={new Set()} current={note.folderId} onPick={(to) => a.onMoveNote(note.id, to)} />
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive" onClick={() => a.onTrashNote(note.id)}><Trash2 />移到回收站</DropdownMenuItem>
      </RowMenu>
    </div>
  )
}

// 行菜单：点“⋯”或在这一行上右键都打开
function RowMenu({ label, open, setOpen, children }: { label: string; open: boolean; setOpen: (open: boolean) => void; children: ReactNode }) {
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button className={rowAction} aria-label={label} title="更多操作" onClick={(e) => e.stopPropagation()}>
          <MoreHorizontal className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48" onClick={(e) => e.stopPropagation()}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// “移动到”子菜单：最上级 + 每个文件夹（自己、自己下面的、以及现在所在的不列）
function MoveToMenu({ folders, exclude, current, onPick }: { folders: Folder[]; exclude: Set<string>; current: string | null; onPick: (to: string | null) => void }) {
  const choices = folders.filter((f) => !exclude.has(f.id) && f.id !== current)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>移动到</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 overflow-auto">
        {current !== null && <DropdownMenuItem onClick={() => onPick(null)}>最上级</DropdownMenuItem>}
        {choices.map((f) => (
          <DropdownMenuItem key={f.id} onClick={() => onPick(f.id)}>{folderLabel(folders, f.id)}</DropdownMenuItem>
        ))}
        {current === null && choices.length === 0 && <DropdownMenuItem disabled>没有别的文件夹</DropdownMenuItem>}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

// 改名：回车或离开输入框时保存，Esc 放弃
function FolderName({ folder, onDone }: { folder: Folder; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(folder.name)
  const { ref, choosing } = useNoteNameInput(setName)
  const done = useRef(false) // 回车后输入框卸载还会触发一次失焦，只算第一次
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    const trimmed = name.trim()
    onDone(save && trimmed && trimmed !== folder.name ? trimmed : null)
  }
  return (
    <input
      ref={ref}
      autoFocus
      onFocus={e => e.currentTarget.select()}
      aria-label="文件夹名称"
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => finish(!choosing)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true)
        if (e.key === "Escape") finish(false)
      }}
      className="min-w-0 flex-1 rounded bg-background px-1 py-[3px] text-list outline-none ring-1 ring-ring"
    />
  )
}
