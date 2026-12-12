import { useEffect, useState } from "react"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { PAGES } from "@/app/pages"
import { getJson } from "@/lib/api"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"

// 和 Agent 用同一个检索（后端 /api/search）：记录按标题、做什么、要点、正文分层命中，字面和意思一起找。
type Kind = "record" | "source" | "note"
type Hit = {
  kind: Kind
  id: string
  title: string
  snippet: string
  score: number
  mode: "bigram" | "semantic" | "weak"
  where: string
  path: string[]
  evidence: { where: string; text: string }[]
}
type Clarify = { ask: string; options: { kind: Kind; id: string; title: string; path: string[]; why: string }[] }
// hint 是写给 Agent 的，网页用自己的说法
type Response = { hits: Hit[]; weak: boolean; clarify?: Clarify; semantic: boolean }

const GROUPS: { kind: Kind; heading: string }[] = [
  { kind: "record", heading: "记录" },
  { kind: "note", heading: "笔记" },
  { kind: "source", heading: "原文" },
]

const MODE_LABEL: Record<Hit["mode"], string | null> = { bigram: null, semantic: "按意思", weak: "弱匹配" }

function Badge({ children }: { children: string }) {
  return <span className="ml-2 shrink-0 rounded border px-1 text-meta text-muted-foreground">{children}</span>
}

export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { records, notes, d } = useData()
  const { go, setCurrentNote, setNoteFolder } = useUi()
  const [query, setQuery] = useState("")
  const [result, setResult] = useState<Response | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open) return
    const q = query.trim()
    setResult(null)
    setError("")
    if (q.length === 0) {
      setLoading(false)
      return
    }
    // 停顿一下再搜；后发的请求回来后，先发的结果就不要了
    let stale = false
    const controller = new AbortController()
    setLoading(true)
    const timer = setTimeout(() => {
      getJson<Response>(`/api/search?q=${encodeURIComponent(q)}`, controller.signal)
        .then((r) => {
          if (!stale) {
            setResult(r)
            setError("")
            setLoading(false)
          }
        })
        .catch((e: unknown) => {
          if (!stale) {
            setError(e instanceof Error ? e.message : "搜索失败")
            setLoading(false)
          }
        })
    }, 150)
    return () => {
      stale = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [query, open])

  // 原文没有自己的页面：打开第一条引用它的记录
  const citingRecord = (sourceId: string) =>
    records.find((r) => d.isCurrent(r.id) && r.keyPoints.some((k) => k.cite?.sourceId === sourceId))?.id

  const select = (kind: Kind, id: string) => {
    if (kind === "note") {
      setCurrentNote(id)
      setNoteFolder(notes.find((note) => note.id === id)?.folderId ?? null)
      go("notes")
    } else {
      go("library", kind === "record" ? id : citingRecord(id))
    }
    onOpenChange(false)
  }

  const hits = result?.hits ?? []
  const clarify = result?.clarify
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} shouldFilter={false} title="搜索" description="在记录、原文和笔记里搜索" className="sm:max-w-2xl">
      <CommandInput value={query} onValueChange={setQuery} placeholder="搜索记录、原文、笔记……说得模糊也行" />
      <CommandList className="max-h-[60vh]">
        {!query.trim() && <>
          <CommandGroup heading="快速前往">
            {PAGES.map(page => <CommandItem key={page.id} value={"page:" + page.id} onSelect={() => {go(page.id); onOpenChange(false)}}>
              <page.icon/>{page.label}
            </CommandItem>)}
          </CommandGroup>
          {notes.length > 0 && <CommandGroup heading="最近的笔记">
            {notes.slice(0, 4).map(note => <CommandItem key={note.id} value={"note:" + note.id} onSelect={() => select("note", note.id)}>{note.title || "无标题笔记"}</CommandItem>)}
          </CommandGroup>}
        </>}
        {query.trim().length > 0 && result !== null && (
          <CommandEmpty>{error || "没有找到。库里可能换了个说法，试试别的词。"}</CommandEmpty>
        )}
        {loading && <div role="status" className="px-4 py-2 text-meta text-muted-foreground">正在搜索…</div>}
        {error && <div role="alert" className="px-4 py-2 text-meta text-destructive">{error}</div>}
        {result?.weak && hits.length > 0 && (
          <div className="px-4 py-2 text-meta text-muted-foreground">以下只是有几个字相同，不一定是你要找的；可以换个说法再搜。</div>
        )}
        {clarify && (
          <CommandGroup heading="分不太清，你要找的是哪一个？">
            {clarify.options.map((option) => (
              <CommandItem key={`clarify:${option.kind}:${option.id}`} value={`clarify:${option.kind}:${option.id}`} onSelect={() => select(option.kind, option.id)} className="border-l-2 border-primary/60">
                <div className="min-w-0">
                  <div className="truncate font-medium">{option.title || "（无标题）"}</div>
                  <div className="truncate text-meta text-muted-foreground">{option.path.join(" / ") || "顶层"}</div>
                  <div className="line-clamp-2 text-meta">{option.why}</div>
                </div>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {GROUPS.map(({ kind, heading }) => {
          const group = hits.filter((h) => h.kind === kind)
          if (group.length === 0) return null
          return (
            <CommandGroup key={kind} heading={heading}>
              {group.map((hit) => {
                const mode = MODE_LABEL[hit.mode]
                return (
                  <CommandItem key={`${hit.kind}:${hit.id}`} value={`${hit.kind}:${hit.id}`} onSelect={() => select(hit.kind, hit.id)}>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center">
                        <span className="truncate">{hit.title || "（无标题）"}</span>
                        {hit.where && <Badge>{hit.where}</Badge>}
                        {mode && <Badge>{mode}</Badge>}
                      </div>
                      {hit.kind === "record" && <div className="truncate text-meta text-muted-foreground">{hit.path.join(" / ") || "顶层"}</div>}
                      {hit.snippet && hit.snippet !== hit.title && <div className="line-clamp-2 text-meta text-muted-foreground">{hit.snippet}</div>}
                    </div>
                  </CommandItem>
                )
              })}
            </CommandGroup>
          )
        })}
        {result !== null && !result.semantic && hits.length > 0 && (
          <div className="px-4 py-2 text-meta text-muted-foreground">这次只用了字面检索（按意思检索没开或还在准备）。</div>
        )}
      </CommandList>
    </CommandDialog>
  )
}
