import { useEffect, useRef, useState } from "react"
import { FileText, Plus, Star, X } from "lucide-react"
import { useUi } from "@/state/ui"
import { useNotes } from "./useNotes"
import { cn } from "@/lib/utils"

const type = "application/x-spring-tab"
export function NoteTabs() {
  const { notebook } = useUi()
  const { note, notes, open, create } = useNotes()
  const [over, setOver] = useState("")
  const active = useRef<HTMLButtonElement>(null)
  const byId = new Map(notes.map(item => [item.id, item]))
  useEffect(() => {
    const item = active.current?.parentElement
    if (!item?.parentElement) return
    const reveal = () => item.scrollIntoView({ block: "nearest", inline: "nearest" })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(item.parentElement)
    return () => observer.disconnect()
  }, [note?.id, notebook.tabs])
  return <>
    <div className="note-tabs flex min-w-0 flex-1 gap-1 overflow-x-auto" aria-label="打开的笔记">
      {notebook.tabs.map(id => {
        const item = byId.get(id)
        if (!item) return null
        const selected = id === note?.id
        const label = item.title || "无标题笔记"
        return <div key={id} draggable className={cn("flex h-8 max-w-48 shrink-0 items-center gap-0.5 rounded-md px-1 text-meta",
          selected ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-muted",
          over === id && "ring-1 ring-inset ring-ring")}
          onDragStart={e => { e.dataTransfer.setData(type, id); e.dataTransfer.effectAllowed = "move" }}
          onDragOver={e => { if (e.dataTransfer.types.includes(type)) { e.preventDefault(); setOver(id) } }}
          onDragEnd={() => setOver("")}
          onDrop={e => { e.preventDefault(); notebook.move("tabs", e.dataTransfer.getData(type), id); setOver("") }}>
          <button ref={selected ? active : undefined} title={label} aria-current={selected} onClick={() => open(id)}
            className="flex h-full min-w-0 items-center gap-1.5 px-1.5">
            {notebook.pins.includes(id) ? <Star size={13} className="shrink-0 fill-current"/> : <FileText size={14} className="shrink-0"/>}
            <span className="truncate">{label}</span>
          </button>
          <button className="grid size-5 shrink-0 place-items-center rounded hover:bg-card" aria-label={"关闭标签 " + label} onClick={() => notebook.close(id)}><X size={13}/></button>
        </div>
      })}
    </div>
    <button aria-label="新建笔记" title="新建笔记" className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted" onClick={() => void create()}><Plus size={17}/></button>
  </>
}
