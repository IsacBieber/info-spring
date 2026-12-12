import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { ReviewRun } from "@/data/types"
import { op, reasonOf } from "@/lib/api"
import { useData } from "@/state/data"
import { cn } from "@/lib/utils"

import { clock, monthDay } from "./time"

// 复核时间线：每次复核一行，新的在上；全部处理完的旧轮次收成一行
export function Timeline({ runs }: { runs: ReviewRun[] }) {
  const [showOld, setShowOld] = useState(false)
  const { refresh } = useData()
  const endRun = async (r: ReviewRun) => {
    if (!window.confirm(`结束这次复核？已查的部分都会保留，下次复核从没查过的接着查。`)) return
    const result = await op("review_end", { run_id: r.run_id })
    if (!result.ok) {
      toast.error(reasonOf(result))
      return
    }
    await refresh()
    toast.success("这一轮复核已结束，进度保留")
  }
  const active = runs.filter((r, i) => i === 0 || !r.finished || r.pending > 0)
  const old = runs.filter((r) => !active.includes(r))
  const row = (r: ReviewRun) => (
    <li key={r.run_id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5">
      <span className="font-medium">{monthDay(r.started_at)}开始</span>
      <span className="text-body text-muted-foreground">
        {r.finished ? "已结束" : "未结束"}，{r.goals.map((g) => `${g.goal} ${g.checked}/${g.total}${g.goal === "好读成体系" ? " 棵" : " 条"}`).join("，")}
        {!r.finished && `，最后活动 ${clock(r.last_activity)}`}
      </span>
      <span className={cn("text-body tabular-nums", !r.finished && "ml-auto")}>
        提出 {r.proposals} 处{r.auto_applied ? `（自动生效 ${r.auto_applied} 处）` : ""}，待处理 {r.pending}
      </span>
      {!r.finished && (
        <Button size="sm" variant="outline" className="h-7 px-2 text-meta" title="结束这一轮复核；已查的判断保留，下次接着查" onClick={() => void endRun(r)}>
          结束本轮
        </Button>
      )}
    </li>
  )
  return (
    <section className="mb-4 overflow-hidden rounded-lg border bg-card">

      <ul className="divide-y">
        {active.map(row)}
        {old.length > 0 &&
          (showOld ? old.map(row) : (
            <li className="px-4 py-2.5 text-body text-muted-foreground">
              更早 {old.length} 次，已全部处理 <button className="text-primary hover:underline" onClick={() => setShowOld(true)}>点开看</button>
            </li>
          ))}
      </ul>
    </section>
  )
}
