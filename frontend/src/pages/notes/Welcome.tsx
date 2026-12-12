import { ArrowUpRight, FileText, NotebookPen, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useNotes } from "./useNotes"
import { useData } from "@/state/data"

export function Welcome({ onNew }: { onNew: () => void }) {
  const { open, notes } = useNotes()
  const { loaded, noteLinks } = useData()
  if (!loaded) return <p className="mx-auto max-w-xl px-6 py-16 text-list text-muted-foreground">正在打开笔记…</p>
  return (
    <div className="spring-enter mx-auto max-w-[680px] px-6 pt-[9vh] pb-12 sm:px-10">
      <NotebookPen className="mb-5 size-9 text-primary" strokeWidth={1.6}/>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[28px] font-semibold tracking-tight">{notes.length ? "继续写作" : "第一篇笔记"}</h1>
        <Button onClick={onNew}><Plus/>新建笔记</Button>
      </div>
      {notes.length > 0 && <section className="mt-5">
        {notes.slice(0,4).map(note => <button key={note.id} onClick={() => open(note.id)}
          className="group flex w-full items-center gap-3 border-b py-3 text-left hover:text-primary">
          <FileText className="size-4 shrink-0 text-muted-foreground"/>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{note.title || "无标题笔记"}</span>
            <span className="block truncate text-meta text-muted-foreground">{noteLinks.info.get(note.id)?.text.slice(0,90) || "空白笔记"}</span>
          </span>
          <time className="hidden text-meta text-muted-foreground sm:block">{note.updated}</time>
          <ArrowUpRight className="size-4 shrink-0 opacity-40 group-hover:opacity-100"/>
        </button>)}
      </section>}
      <div className="mt-8 space-y-3 text-list text-muted-foreground">
        <p><kbd>#</kbd> 加空格创建章节，打开大纲可跳转和折叠。</p>
        <p><kbd>[[</kbd> 引用其他笔记或知识库里的结论。</p>
        <p><kbd>Ctrl + Shift + F</kbd> 进入专注写作，按 <kbd>Esc</kbd> 退出。</p>
      </div>
    </div>
  )
}
