import { useRef, useState } from "react"
import { toast } from "sonner"
import { getJson, op, reasonOf, type ApiResult } from "@/lib/api"
import type { Proposal } from "@/data/types"
import { availableBatches, batchMatches, organize, type Batch } from "@/lib/reviewQueue"
import { useData } from "@/state/data"

type Closure = { id: string; title: string; items: { kind: string; text: string }[]; seqs: number[] }
type Result = { decision_id?: string; closure?: Closure["items"]; closure_seqs?: number[] }

export function useDecisions() {
  const { refresh } = useData()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const [closure, setClosure] = useState<Closure | null>(null)

  async function send(name: string, input: Record<string, unknown>, handle: (res: ApiResult<Result>) => void, batch?: Batch) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      if (batch) {
        // 已安装的旧服务没有 proposal_ids 校验，提交之前再向服务核对一次完整队列。
        try {
          const live = await getJson<{proposals: Proposal[]}>("/api/queue")
          const { pending } = organize(live.proposals, new Set())
          if (!availableBatches(pending, pending).some(b => batchMatches(b, batch))) {
            toast.error("这批建议已变化，请重新预览")
            await refresh()
            return
          }
        } catch {
          toast.error("无法核对队列，未提交本批改动")
          return
        }
      }
      const result = await op<Result>(name, input)
      handle(result)
      await refresh()
    } finally {
      setBusy(false)
      lock.current = false
    }
  }

  function undo(id: string, title: string, confirm?: number[]) {
    return send("undo", { decision_id: id, ...(confirm ? { confirm } : {}) }, result => {
      if (result.ok) {
        setClosure(null)
        toast.success("已撤回")
        return
      }
      const data = result.result as Result | undefined
      if (result.errors[0]?.code === "UNDO_BLOCKED" && data?.closure && data.closure_seqs) {
        setClosure({ id, title, items: data.closure, seqs: data.closure_seqs })
      } else {
        toast.error(reasonOf(result))
      }
    })
  }

  function decide(id: string, title: string, decision: string, options: Record<string, unknown>, label: string, done: (error?: string) => void) {
    return send("decide", { proposal_id: id, decision, options }, result => {
      if (!result.ok) {
        done(reasonOf(result))
        return
      }
      done()
      const decisionId = result.result.decision_id
      toast.success(label, { description: title, duration: 5500,
        action: decisionId ? { label: "撤回", onClick: () => void undo(decisionId, title) } : undefined })
    })
  }
  return { busy, decide, undo, closure, setClosure, send }
}
