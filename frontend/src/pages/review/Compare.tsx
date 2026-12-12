import { useMemo, useState } from "react"
import { diffChars } from "diff"
import { Columns2, Rows2 } from "lucide-react"
import type { DiffPart, Proposal } from "@/data/types"
import { cn } from "@/lib/utils"

function compare(p: Proposal): DiffPart[][] {
  if (p.check?.diff.length) return p.check.diff
  const before = p.before ?? ""
  const after = p.after ?? ""
  // 极长的非文字提案限制最坏情况的比较成本。超出预算时仍逐字展示两份完整文本。
  const parts = p.kind === "record_moved" ? null : diffChars(before, after, { maxEditLength: 900 })
  if (!parts) return [[{ kind: "del", text: before }, { kind: "add", text: after }]]
  return [parts.map(part => ({
    kind: part.added ? "add" : part.removed ? "del" : "same",
    text: part.value,
  }))]
}

function Line({ parts, side }: { parts: DiffPart[]; side: "old" | "new" }) {
  const old = side === "old"
  const items = parts.filter(p => p.kind !== (old ? "add" : "del"))
  return <div className="min-w-0 flex-1 whitespace-pre-wrap px-4 py-3 leading-[1.85] [overflow-wrap:anywhere]">
    <span className="sr-only">{old ? "原文" : "建议"}</span>
    {items.length ? items.map((part, i) => part.kind === "same" ? part.text :
      <mark key={i} className={cn("rounded-sm py-0.5 text-inherit", old ? "bg-diff-del decoration-destructive/60 line-through" : "bg-diff-add")}>{part.text}</mark>
    ) : <span className="text-muted-foreground">—</span>}
  </div>
}

export function Compare({ p, split, onSplit }: { p: Proposal; split: boolean; onSplit?: (value: boolean) => void }) {
  const rows = useMemo(() => compare(p), [p])
  const [all, setAll] = useState(false)
  if (p.before === null && p.after === null && !p.check?.diff.length) return null
  const move = p.kind === "record_moved"
  const changes = rows.filter(parts => parts.some(x => x.kind !== "same"))
  const canFold = changes.length > 0 && rows.length > changes.length
  const displayed = !all && canFold ? changes : rows
  return <div className="review-compare">
    {onSplit && <div className="mb-2 flex items-center gap-2">
      <h3 className="mr-auto text-list font-semibold">{move ? "上级记录" : "改动对照"}</h3>
      {canFold && <button className="text-meta text-primary hover:underline" onClick={() => setAll(!all)}>{all ? "只看改动" : "展开未改动的 " + (rows.length - changes.length) + " 段"}</button>}
      <div className="compare-toggle rounded-md bg-muted p-0.5">
        {([true, false] as const).map(s => {
          const Icon = s ? Columns2 : Rows2
          return <button key={String(s)} className={cn("inline-flex items-center gap-1 rounded px-2 py-1 text-meta", split === s && "bg-card shadow-xs")}
            aria-pressed={split === s} onClick={() => onSplit(s)}><Icon size={14}/>{s ? "并排" : "上下"}</button>
        })}
      </div>
    </div>}
    <div className={cn("overflow-hidden rounded-lg border bg-card text-[15px]", split && "compare-split")}>
      <div className="compare-head divide-x border-b bg-muted/50 text-meta font-medium">
        <div className="px-4 py-1.5 text-muted-foreground">修改前</div>
        <div className="px-4 py-1.5 text-primary">建议改为</div>
      </div>
      {displayed.map((parts, i) => <div key={i} className="compare-row border-b last:border-b-0">
        <div><div className="compare-label text-muted-foreground">修改前</div><Line parts={parts} side="old" /></div>
        <div><div className="compare-label text-primary">建议改为</div><Line parts={parts} side="new" /></div>
      </div>)}
    </div>
  </div>
}
