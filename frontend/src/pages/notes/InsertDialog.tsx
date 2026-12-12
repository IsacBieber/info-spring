import { useEffect, useMemo, useRef, useState } from "react"
import { BookOpen, FileText, Search } from "lucide-react"
import { toast } from "sonner"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { reference, type Target } from "@/lib/noteDocument"
import { cn } from "@/lib/utils"
import { folderLabel } from "./useNotes"
import type { Ed } from "./Toolbar"

type Pick = Target & { title: string; subtitle: string; quote?: string }
export type InsertMode = "link" | "markdown"
export function InsertDialog({ editor, mode, close }: { editor: Ed; mode: InsertMode; close: () => void }) {
  const { notes, noteLinks, records, folders } = useData()
  const { currentNote } = useUi()
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState<"all" | Target["kind"]>("all")
  const [index, setIndex] = useState(0)
  const [limit, setLimit] = useState(40)
  const [busy, setBusy] = useState(false)
  const selected = useRef<HTMLButtonElement>(null)
  const markdown = mode === "markdown"
  const matches = useMemo(() => {
    if (markdown) return []
    const term = query.trim().toLowerCase()
    const byTitle: Pick[] = []
    const byText: Pick[] = []
    function add(item: Pick, content: string) {
      if (!term || item.title.toLowerCase().includes(term) || item.id.toLowerCase() === term) byTitle.push(item)
      else if (content.toLowerCase().includes(term)) byText.push(item)
    }
    if (filter !== "record") {
      for (const note of notes) {
        if (note.id === currentNote) continue
        add({ kind: "note", id: note.id, title: note.title || "无标题笔记", subtitle: folderLabel(folders, note.folderId) }, noteLinks.info.get(note.id)?.text ?? "")
      }
    }
    if (filter !== "note") {
      for (const r of records) {
        if (r.supersededBy) continue
        const point = r.keyPoints.find(k => k.text.toLowerCase().includes(term)) ?? r.keyPoints[0]
        add({ kind: "record", id: r.id, title: r.title, subtitle: point?.text || r.purpose, quote: point?.text },
          term ? r.purpose + "\n" + r.detail + "\n" + (point?.text ?? "") : "")
      }
    }
    return [...byTitle, ...byText]
  }, [notes, noteLinks, records, folders, currentNote, filter, query, markdown])
  const pos = Math.max(0, Math.min(index, matches.length - 1))
  useEffect(() => { selected.current?.scrollIntoView({ block: "nearest" }) }, [pos])
  function insert(item: Pick, quote = false) {
    // 无需自定义块，旧客户端也能显示标题，全文检索和 MCP 仍能看到引用文字。
    const label = editor.getSelectedText() || item.title
    const link = { type: "link" as const, href: reference(item), content: label }
    editor.insertInlineContent(quote && item.quote ? ["“" + item.quote + "” · ", link, " "] : [link, " "], { updateSelection: true })
    close()
  }
  async function convert() {
    if (busy || !query.trim()) return
    setBusy(true)
    try {
      const blocks = await editor.tryParseMarkdownToBlocks(query)
      const current = editor.getTextCursorPosition().block
      if (!blocks.length) throw new Error()
      if (current.type === "paragraph" && Array.isArray(current.content) && current.content.length === 0 && !current.children.length) {
        editor.replaceBlocks([current], blocks)
      } else editor.insertBlocks(blocks, current, "after")
      editor.setTextCursorPosition(blocks[blocks.length - 1], "end")
      close()
    } catch {
      toast.error("无法插入这段 Markdown，请检查内容后再试")
    } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close() }}>
    <DialogContent className="max-h-[90dvh] gap-3 overflow-y-auto p-5 sm:max-w-xl" onCloseAutoFocus={e => { e.preventDefault(); editor.focus() }}>
      <DialogHeader>
        <DialogTitle>{markdown ? "插入 Markdown" : "引用笔记或知识记录"}</DialogTitle>
        <DialogDescription>{markdown ? "粘贴 Markdown，可在当前段落下方插入排版后的内容。空段落会直接替换。" : "输入 [[ 或点击工具栏的引用按钮。选中文字后插入，可保留原来的文字。"}</DialogDescription>
      </DialogHeader>
      {markdown ? <>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-meta text-muted-foreground">
          {[["#","标题"],["-","列表"],["1.","编号"],["[]","待办"],[">","引用"],["```","代码块"]].map(([key,label]) =>
            <span key={key}><kbd>{key}</kbd> {label}</span>)}
        </div>
        <p className="text-meta text-muted-foreground">也可在正文行首输入上面的符号，再按空格。</p>
        <textarea aria-label="Markdown 内容" value={query} onChange={e => setQuery(e.target.value)} className="h-[32vh] resize-none rounded-lg border bg-card p-3 font-mono text-list outline-ring" placeholder={"## 小节标题\n\n- 第一项\n- 第二项"}/>
        <Button className="justify-self-end" disabled={!query.trim() || busy} onClick={() => void convert()}>插入正文</Button>
      </> : <>
        <label className="flex items-center gap-2 rounded-lg border bg-card px-3 focus-within:border-ring"><Search size={16} className="text-muted-foreground"/>
          <input placeholder="搜索标题、正文、关键结论…" value={query} onChange={e => {setQuery(e.target.value); setIndex(0); setLimit(40)}}
            aria-label="查找引用" className="h-10 min-w-0 flex-1 text-list outline-none"
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault()
                setIndex(Math.max(0, Math.min(matches.length - 1, pos + (e.key === "ArrowDown" ? 1 : -1))))
              }
              if (e.key === "Enter" && matches[pos]) { e.preventDefault(); insert(matches[pos]) }
            }}/>
        </label>
        <div className="flex gap-1">
          {(["all", "note", "record"] as const).map((f,i) => <button key={f} aria-pressed={filter === f} onClick={() => {setFilter(f); setIndex(0); setLimit(40)}}
            className={cn("rounded-md px-3 py-1 text-meta", filter === f ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")}>{["全部","笔记","知识记录"][i]}</button>)}
        </div>
        <div className="max-h-[40vh] overflow-y-auto">
          {!matches.length && <p className="py-6 text-center text-list text-muted-foreground">没有匹配的笔记或记录</p>}
          {matches.slice(0,Math.max(limit, pos+1)).map((item,i) => <div key={reference(item)} className={cn("flex items-center rounded-lg px-2 hover:bg-muted", pos === i && "bg-muted")}>
            <button ref={pos === i ? selected : undefined} className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left" onClick={() => insert(item)}>
              {item.kind === "note" ? <FileText size={16} className="shrink-0 text-muted-foreground"/> : <BookOpen size={16} className="shrink-0 text-primary"/>}
              <span className="min-w-0"><span className="block truncate text-list font-medium">{item.title}</span>
              <span className="block truncate text-meta text-muted-foreground" title={item.subtitle}>{item.subtitle}</span></span>
            </button>
            {item.quote && <button title={item.quote} onClick={() => insert(item,true)} className="shrink-0 rounded p-1.5 text-meta text-primary hover:bg-accent">引用结论</button>}
          </div>)}
          {matches.length > Math.max(limit, pos+1) && <button className="w-full rounded-md py-2 text-meta text-primary hover:bg-muted"
            onClick={() => setLimit(Math.max(limit, pos+1) + 40)}>显示更多 · 共 {matches.length} 条</button>}
        </div>
      </>}
    </DialogContent>
  </Dialog>
}
