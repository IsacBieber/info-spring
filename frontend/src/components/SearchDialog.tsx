import { useEffect, useState } from "react"
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { getJson } from "@/lib/api"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"

// 和 Agent 用同一个检索（后端 /api/search）：记录、原文、笔记一起搜，弱匹配单独标出。
type Hit = { kind: "record" | "source" | "note"; id: string; title: string; snippet: string; score: number; mode: "bigram" | "weak" }
// hint 是写给 Agent 的，网页用自己的说法
type Response = { hits: Hit[]; weak: boolean }

const GROUPS: { kind: Hit["kind"]; heading: string }[] = [
  { kind: "record", heading: "记录" },
  { kind: "note", heading: "笔记" },
  { kind: "source", heading: "原文" },
]

export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { records, d } = useData()
  const { go, setCurrentNote } = useUi()
  const [query, setQuery] = useState("")
  const [result, setResult] = useState<Response | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    const q = query.trim()
    if (q.length === 0) {
      setResult(null)
      setError("")
      return
    }
    // 停顿一下再搜；后发的请求回来后，先发的结果就不要了
    let stale = false
    const timer = setTimeout(() => {
      getJson<Response>(`/api/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (!stale) {
            setResult(r)
            setError("")
          }
        })
        .catch((e: unknown) => {
          if (!stale) setError(e instanceof Error ? e.message : "搜索失败")
        })
    }, 150)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [query])

  // 原文没有自己的页面：打开第一条引用它的记录
  const citingRecord = (sourceId: string) =>
    records.find((r) => d.isCurrent(r.id) && r.keyPoints.some((k) => k.cite?.sourceId === sourceId))?.id

  const select = (hit: Hit) => {
    if (hit.kind === "note") {
      setCurrentNote(hit.id)
      go("notes")
    } else {
      go("library", hit.kind === "record" ? hit.id : citingRecord(hit.id))
    }
    onOpenChange(false)
  }

  const where = (hit: Hit) => {
    if (hit.kind !== "record") return hit.snippet
    return d.ancestors(hit.id).slice(0, -1).map((a) => a.title).join(" / ") || "顶层"
  }

  const hits = result?.hits ?? []
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} shouldFilter={false} title="搜索" description="在记录、原文和笔记里搜索">
      <CommandInput value={query} onValueChange={setQuery} placeholder="搜索记录、原文、笔记……" />
      <CommandList>
        {query.trim().length > 0 && result !== null && (
          <CommandEmpty>{error || "没有找到。库里可能换了个说法，试试别的词。"}</CommandEmpty>
        )}
        {error && hits.length > 0 && <div className="px-4 py-2 text-meta text-destructive">{error}</div>}
        {result?.weak && hits.length > 0 && (
          <div className="px-4 py-2 text-meta text-muted-foreground">以下只是有几个字相同，不一定是你要找的；可以换个说法再搜。</div>
        )}
        {GROUPS.map(({ kind, heading }) => {
          const group = hits.filter((h) => h.kind === kind)
          if (group.length === 0) return null
          return (
            <CommandGroup key={kind} heading={heading}>
              {group.map((hit) => (
                <CommandItem key={`${hit.kind}:${hit.id}`} value={`${hit.kind}:${hit.id}`} onSelect={() => select(hit)}>
                  <div className="min-w-0">
                    <div className="truncate">
                      {hit.title || "（无标题）"}
                      {hit.mode === "weak" && <span className="ml-2 text-meta text-muted-foreground">弱匹配</span>}
                    </div>
                    <div className="truncate text-meta text-muted-foreground">{where(hit)}</div>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          )
        })}
      </CommandList>
    </CommandDialog>
  )
}
