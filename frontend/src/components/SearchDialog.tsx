import { useEffect, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, BookOpen, CornerDownLeft, FileText, LoaderCircle, NotebookPen, SearchX } from "lucide-react"
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { PAGES } from "@/app/pages"
import { getJson } from "@/lib/api"
import type { Source } from "@/data/types"
import { excerptOf, kindName, matchName, noteLocation, type Hit, type Kind, type SearchMode } from "@/lib/search"
import { indexMessage, useSearch } from "@/lib/useSearch"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { highlights } from "../../../shared/search-fragments"

const icons = { note: NotebookPen, record: BookOpen, source: FileText }
const modes = { hybrid: "综合", keyword: "关键词", semantic: "语义" }
const scopes = { all: "全部", ...kindName }
const descriptions = {
  hybrid: "兼顾原词和相近的意思",
  keyword: "只查字词、缩写和编号",
  semantic: "按意思查找，适合换一种说法",
}

function Marked({ text, hit }: { text: string; hit: Hit }) {
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const { start, end } of highlights(text, hit.terms ?? [])) {
    nodes.push(text.slice(cursor, start), <mark key={start}>{text.slice(start, end)}</mark>)
    cursor = end
  }
  return <>{nodes}{text.slice(cursor)}</>
}

function ResultRow({ hit, select }: { hit: Hit; select: () => void }) {
  const Icon = icons[hit.kind]
  const snippet = excerptOf(hit)
  const path = hit.path.join(" / ")
  return <CommandItem value={hit.kind + ":" + hit.id} onSelect={select} className="search-hit">
    <span className="search-icon"><Icon size={17}/></span>
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[16px] font-semibold"><Marked text={hit.title || "无标题" } hit={hit}/></span>
        <span className="search-reason" data-weak={hit.mode === "weak"}>{matchName(hit)}</span>
      </div>
      {snippet && <p className="mt-0.5 line-clamp-2 text-meta break-words text-foreground/85"><Marked text={snippet} hit={hit}/></p>}
      <div className="mt-1 truncate text-[13px] text-muted-foreground">
        {kindName[hit.kind]}{hit.where && hit.where !== kindName[hit.kind] && " · " + hit.where}{path && " · " + path}
      </div>
    </div>
    <CornerDownLeft className="search-return size-4"/>
  </CommandItem>
}

// 直接打开命中的原文。没有任何记录引用它时也能读，原文始终作为文本渲染。
function SourcePreview({ hit, back, openRecord }: { hit: Hit; back: () => void; openRecord: (id: string) => void }) {
  const { d, records } = useData()
  const [source, setSource] = useState<Source>()
  const [error, setError] = useState("")
  const target = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    getJson<Source>("/api/source?id=" + encodeURIComponent(hit.id), controller.signal)
      .then(s => { if (!controller.signal.aborted) setSource(s) })
      .catch((e: Error) => { if (!controller.signal.aborted) setError(e.message) })
    return () => controller.abort()
  }, [hit.id])
  useEffect(() => { target.current?.scrollIntoView({ block: "center" }) }, [source])
  const text = source?.text ?? ""
  const snippet = excerptOf(hit).replace(/^…|…$/gu, "")
  const match = snippet && text.match(new RegExp(snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/gu, "\\s+"), "iu"))
  const start = match ? match.index ?? 0 : 0
  const end = start + (match ? match[0].length : 0)
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex items-center gap-3 border-b py-3 pr-12 pl-4">
      <button className="flex shrink-0 items-center gap-1 rounded p-1 text-meta text-primary hover:bg-muted" onClick={back} autoFocus><ArrowLeft size={16}/>返回</button>
      <h3 className="truncate font-semibold" title={hit.title}>{hit.title || "原文"}</h3>
    </div>
    <div className="min-h-0 flex-1 overflow-auto p-6">
      {error && <p className="text-destructive" role="alert">{error}</p>}
      {!source && !error && <p role="status">正在打开原文…</p>}
      {source && <>
        <div className="mb-4 text-meta text-muted-foreground">{source.kind} · {source.id}</div>
        <div className="search-source text-[16px] leading-8 break-words whitespace-pre-wrap">{text.slice(0, start)}
          {match && <span className="bg-accent" ref={target}><Marked text={text.slice(start, end)} hit={hit}/></span>}{text.slice(end)}
        </div>
        {records.filter(r => d.isCurrent(r.id) && r.keyPoints.some(k => k.cite?.sourceId === source.id)).map(r =>
          <button key={r.id} className="mt-3 block w-full rounded bg-muted p-3 text-left text-meta text-primary hover:bg-accent" onClick={() => openRecord(r.id)}>引用记录 · {r.title}</button>)}
      </>}
    </div>
  </div>
}

export function SearchDialog({ open, noteQuery, onOpenChange }: { open: boolean; noteQuery?: string; onOpenChange: (o: boolean) => void }) {
  const { notes } = useData()
  const { go, setCurrentNote, setNoteFolder, notebook } = useUi()
  const [query, setQuery] = useState(noteQuery ?? "")
  const [mode, setMode] = useState<SearchMode>("hybrid")
  const [scope, setScope] = useState<Kind | "all">(noteQuery ? "note" : "all")
  const [composing, setComposing] = useState(false)
  const [preview, setPreview] = useState<Hit>()
  const input = useRef<HTMLInputElement>(null)
  const q = query.trim()
  const quoted = /^(?:".+"|“.+”)$/u.test(q.normalize("NFKC"))
  const params = new URLSearchParams({ q, mode })
  if (scope !== "all") params.set("kind", scope)
  const path = open && q && !composing ? "/api/search?" + params.toString() : ""
  const request = useSearch(path, !quoted && mode !== "keyword")
  const result = request?.data
  const hits = result?.hits ?? []
  const loading = !!path && !request
  const index = result && !quoted && mode !== "keyword" ? indexMessage(result) : ""
  useEffect(() => {
    if (!open) { setPreview(undefined); setComposing(false); return }
    if (!preview) {
      input.current?.focus()
      input.current?.select()
    }
  }, [open, preview])

  function select(kind: Kind, id: string, hit?: Hit) {
    if (kind === "source" && hit) return setPreview(hit)
    if (kind === "note") {
      const note = notes.find(n => n.id === id)
      setCurrentNote(id)
      setNoteFolder(note?.folderId ?? null)
      if (note && hit) notebook.setLocation(noteLocation(note.blocks, hit))
      go("notes")
    } else go("library", id, hit)
    onOpenChange(false)
  }
  const filters = <T extends string,>(group: string, labels: Record<T, string>, value: T, set: (v: T) => void, tips?: Record<T, string>) => (
    <div role="group" aria-label={group}>
      {(Object.keys(labels) as T[]).map(k => <button key={k} type="button" aria-pressed={value === k} title={tips?.[k]}
        onMouseDown={e => e.preventDefault()} onKeyDown={e => e.stopPropagation()}
        onClick={() => { set(k); input.current?.focus() }}>{labels[k]}</button>)}
    </div>
  )

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="spring-search flex flex-col gap-0 overflow-hidden bg-popover p-0 sm:max-w-[720px]"
      onEscapeKeyDown={e => { if (preview) { e.preventDefault(); setPreview(undefined) } }}>
      <DialogTitle className="sr-only">{preview ? "查看原文" : "搜索知识库"}</DialogTitle>
      <DialogDescription className="sr-only">查找笔记、记录与原文，使用上下键选择，回车打开。</DialogDescription>
      {preview ? <SourcePreview hit={preview} back={() => setPreview(undefined)} openRecord={id => select("record", id)}/> :
      <Command shouldFilter={false} label="搜索知识库" className="min-h-0">
        <CommandInput ref={input} value={query} onValueChange={setQuery}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          placeholder="搜笔记、记录、原文，或直接提问" />
        <div className="search-filters">
          {filters("查找范围", scopes, scope, setScope)}
          {filters("搜索方式", modes, mode, setMode, descriptions)}
        </div>
        <CommandList className="min-h-0 max-h-none flex-1 px-2 py-1.5" aria-busy={loading} key={path}>
          {!q && <>
            {notes.length > 0 && (scope === "all" || scope === "note") && <CommandGroup heading="最近的笔记">
              {notes.slice(0, 4).map(note => <CommandItem key={note.id} value={"note:" + note.id} onSelect={() => select("note", note.id)}>
                <NotebookPen/><span className="truncate">{note.title || "无标题笔记"}</span>
              </CommandItem>)}
            </CommandGroup>}
            <CommandGroup heading="快速前往">
              {PAGES.map(page => <CommandItem key={page.id} value={"page:" + page.id} onSelect={() => {go(page.id); onOpenChange(false)}}>
                <page.icon/>{page.label}
              </CommandItem>)}
            </CommandGroup>
          </>}
          {loading && <div className="search-empty" role="status"><LoaderCircle size={19} className="motion-safe:animate-spin"/>正在查找…</div>}
          {request?.error && <div role="alert" className="search-empty text-destructive">{request.error}</div>}
          {result && hits.length === 0 && <div className="search-empty" role="status"><SearchX size={25}/>
            <strong className="text-foreground">没有找到匹配的内容</strong>
            {scope !== "all" ? <button className="rounded text-primary hover:underline" onClick={() => { setScope("all"); input.current?.focus() }}>在全部内容中查找</button>
              : quoted ? "去掉引号可以查找相近的内容" : "可以去掉几个限定词，或换个说法"}
          </div>}
          {hits.length > 0 && <>
            {(result?.weak || result?.clarify) && <p className="px-3 py-2 text-meta text-muted-foreground">
              {result.weak ? "只找到少量相近的线索，试试更具体的关键词。" : "有几个相近的结果，可以结合所在课题和片段选择。"}
            </p>}
            {hits.map(hit => <ResultRow key={hit.kind + hit.id} hit={hit} select={() => select(hit.kind, hit.id, hit)}/>)}
          </>}
        </CommandList>
        <div className="search-footer">
          <span role="status">{result ? (hits.length === 20 ? "前 20 条" : hits.length + " 条结果") + " · " : ""}
            {quoted ? "原句匹配" : index || (q ? descriptions[mode] : "用双引号查原句")}</span>
          <span className="hidden shrink-0 sm:inline">↑ ↓ 选择　↵ 打开　Esc 关闭</span>
        </div>
      </Command>}
    </DialogContent>
  </Dialog>
}
