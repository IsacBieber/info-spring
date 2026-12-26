import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { coalesceRefresh } from "../../../shared/refresh"
import type { ArchiveEntry, Folder, Note, Proposal, RecordItem, Relation, ReviewRun, Trust } from "@/data/types"
import { isOpenStatus } from "@/data/types"
import { getJson } from "@/lib/api"
import { releaseSaved } from "@/lib/noteSessions"
import { noteIndex } from "@/lib/noteDocument"
import { derive, type Derived } from "@/lib/derive"

// 数据层：从本机服务取全库的当前样子（/api/snapshot），服务推送有新事件时整份重取。
// 页面只读这里；写操作直接调 lib/api 的 op()，写完等推送刷新，不在前端自己改数据。

type Data = {
  loaded: boolean
  error: string | null
  records: RecordItem[]
  relations: Relation[]
  d: Derived
  proposals: Proposal[]
  runs: ReviewRun[]
  noteLinks: ReturnType<ReturnType<typeof noteIndex>>
  notes: Note[]
  folders: Folder[]
  archive: ArchiveEntry[]
  /** 写完立刻重取（不等推送）。 */
  refresh: () => Promise<void>
}

// ---- 接口返回的形状（后端 ops/web.ts） ----

type WebRecord = {
  id: string
  parent: string | null
  root: boolean
  title: string
  purpose: string
  goal: string | null
  progress: string | null
  key_points: { kp_id: string; text: string; cite: { source_id: string; quote: string } | null }[]
  detail: string
  trust: "有依据" | "未核实" | "有争议"
  decision: boolean
  superseded_by: string | null
  updated_at: string
}

type Snapshot = {
  seq: number
  records: WebRecord[]
  relations: { id: string; type: string; from: string; to: string }[]
  folders: { id: string; name: string; parent: string | null }[]
  notes: { id: string; title: string; folder_id: string; blocks: unknown[]; rev: number; updated_at: string; saved_at?: string }[]
  review: { proposals: Proposal[]; timeline: ReviewRun[] }
  archive: { call_id: string; status: ArchiveEntry["status"]; at: string; titles: string[]; question: { ask: string; answered: boolean } | null; reason: string | null; attempts: number }[]
}

const TRUST: Record<WebRecord["trust"], Trust> = { 有依据: "ok", 未核实: "none", 有争议: "disputed" }
const RELATION: Record<string, Relation["type"]> = { 支持: "supports", 矛盾: "contradicts", 引用: "cites", 相关: "related" }

/** 后端的时间（ISO）显示成“10-25 18:40”。 */
export function shortTime(iso: string): string {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`
}

function toRecord(r: WebRecord): RecordItem {
  return {
    id: r.id,
    parent: r.parent,
    root: r.root || undefined,
    title: r.title,
    purpose: r.purpose,
    state: r.root ? { goal: r.goal ?? "", progress: r.progress ?? "" } : undefined,
    keyPoints: r.key_points.map((k) => ({ id: k.kp_id, text: k.text, cite: k.cite ? { sourceId: k.cite.source_id, quote: k.cite.quote } : undefined })),
    detail: r.detail,
    trust: TRUST[r.trust],
    decision: r.decision || undefined,
    supersededBy: r.superseded_by ?? undefined,
    updated: shortTime(r.updated_at),
  }
}

function fromSnapshot(s: Snapshot) {
  const records = s.records.map(toRecord)
  const relations: Relation[] = [
    ...s.relations.map((x) => ({ id: x.id, from: x.from, to: x.to, type: RELATION[x.type] ?? "related" })),
    ...records.flatMap((r) => (r.supersededBy ? [{ id: `supersedes-${r.id}`, from: r.supersededBy, to: r.id, type: "supersedes" as const }] : [])),
  ]
  return {
    records,
    relations,
    proposals: s.review.proposals,
    runs: s.review.timeline,
    folders: s.folders,
    notes: s.notes.map((n) => ({ id: n.id, title: n.title, folderId: n.folder_id === "" ? null : n.folder_id, blocks: n.blocks, rev: n.rev, updated: shortTime(n.updated_at), savedAt: n.saved_at })),
    archive: s.archive.map((a) => ({ id: a.call_id, status: a.status, titles: a.titles, at: shortTime(a.at), question: a.question ?? undefined, reason: a.reason ?? undefined, tries: a.attempts })),
  }
}

const EMPTY = fromSnapshot({ seq: 0, records: [], relations: [], folders: [], notes: [], review: { proposals: [], timeline: [] }, archive: [] })

const DataContext = createContext<Data | null>(null)

export function DataProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lastSeq = useRef(-1)
  const refresh = useMemo(() => coalesceRefresh(async () => {
    try {
      const snapshot = await getJson<Snapshot>("/api/snapshot")
      const next = fromSnapshot(snapshot)
      releaseSaved(next.notes)
      setState(next)
      lastSeq.current = snapshot.seq
      setLoaded(true)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取失败")
    }
  }), [])

  // 第一次取数；之后服务每写入一批事件推一条，攒 150 毫秒再重取一次
  useEffect(() => {
    // 先建立推送，再读一次快照，避免启动时连续请求两份全库。推送迟迟未通也能先读数据。
    const events = new EventSource("/api/events")
    const fallback = window.setTimeout(() => void refresh(), 300)
    let timer: number | undefined
    let through = -1
    events.onmessage = event => {
      let seq: unknown
      try { seq = JSON.parse(event.data).seq } catch { /* 未知事件也刷新 */ }
      // 写入被拦时没有序号，最近归档仍需更新。
      through = typeof seq === "number" ? Math.max(through, seq) : Infinity
      if (timer !== undefined) return
      timer = window.setTimeout(() => {
        timer = undefined
        if (through > lastSeq.current) void refresh()
        through = -1
      }, 150)
    }
    events.onerror = () => setError("和 Info Spring 服务的连接断了，正在重连…")
    events.onopen = () => {
      window.clearTimeout(fallback)
      setError(null)
      void refresh()
    }
    return () => {
      window.clearTimeout(fallback)
      window.clearTimeout(timer)
      events.close()
    }
  }, [refresh])

  const d = useMemo(() => derive(state.records, state.relations), [state.records, state.relations])
  const index = useMemo(noteIndex, [])
  const noteLinks = useMemo(() => index(state.notes), [index, state.notes])
  const value: Data = { ...state, d, noteLinks, loaded, error, refresh }
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export function useData() {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error("useData 必须在 DataProvider 内使用")
  return ctx
}

// 评审的派生状态：待处理 = 还能决定的；关键 = 涉及你的决定和含义变动里待处理的
export function useReviewState() {
  const { proposals } = useData()
  return useMemo(() => {
    const visible = proposals.filter((p) => p.status !== "已失效（被取代）")
    const pending = visible.filter((p) => isOpenStatus(p.status))
    const keyPending = pending.filter((p) => p.group === "涉及你的决定" || p.group === "含义变动")
    return { visible, pending, keyPending }
  }, [proposals])
}
