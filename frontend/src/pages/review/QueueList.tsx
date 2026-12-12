import { useLayoutEffect, useRef, useState } from "react"
import { ArrowUpRight, Link2 } from "lucide-react"
import type { Proposal } from "@/data/types"
import { cn } from "@/lib/utils"

const HEIGHT = 104
const BUFFER = 6

// 大队列只挂载可见行和上下缓冲区。滚动时不对所有建议做差异比较。
export function QueueList({ rows, index, choose, busy }: {
  rows: Proposal[]; index: number; choose: (i: number) => void; busy: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const [start, setStart] = useState(0)
  const active = rows[index]?.proposal_id
  const [size, setSize] = useState(12)
  useLayoutEffect(() => {
    const el = box.current!
    const observer = new ResizeObserver(() => setSize(Math.ceil(el.clientHeight / HEIGHT) + 1))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = box.current!
    if (!el.clientHeight) return
    const top = index * HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + HEIGHT - el.clientHeight
    setStart(Math.floor(el.scrollTop / HEIGHT))
  }, [index, active, size])
  const from = Math.min(Math.max(0, rows.length - size), Math.max(0, start - BUFFER))
  const visible = rows.slice(from, from + size + BUFFER * 2)
  return <div ref={box} aria-label="建议列表" className="min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={e => setStart(Math.floor(e.currentTarget.scrollTop / HEIGHT))}>
    <div style={{height: rows.length * HEIGHT, paddingTop: from * HEIGHT}}>
      {visible.map((p, i) => <button key={p.proposal_id} disabled={busy} aria-current={from + i === index || undefined}
        onClick={() => choose(from + i)} style={{height: HEIGHT}}
        className={cn("review-row block w-full border-b px-4 py-2 text-left transition-colors", from + i === index ? "bg-accent" : "hover:bg-muted/65")}>
        <span className="flex items-center gap-2 text-meta text-muted-foreground">
          <span className="review-tag" data-group={p.group}>{p.group}</span>
          <span className="ml-auto truncate">{p.status === "待处理" ? (p.choice ? "待选择" : "目标 · " + p.goal) : p.decided?.auto || p.autoApplied ? "自动生效" : p.status}</span>
          {p.status === "需先接受依赖" ? <Link2 size={14}/> : p.choice && <ArrowUpRight size={14}/>}
        </span>
        <span className="mt-1 block truncate text-[15px] font-medium">{p.summary}</span>
        <span className="mt-0.5 block truncate text-meta text-muted-foreground">{p.target_title || p.target}</span>
      </button>)}
    </div>
  </div>
}
