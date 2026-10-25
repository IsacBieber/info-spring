import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react"
import {
  ARCHIVE, CHANGES, FOLDERS, NOTES, RECORDS, RELATIONS,
  type ArchiveEntry, type Change, type Folder, type Note, type RecordItem,
} from "@/data/sample"
import { derive, type Derived } from "@/lib/derive"

export type Decision = { state: "accepted" | "rejected"; comment?: string; chosen?: string; edited?: string }

// 数据层：记录、评审决定、笔记、文件夹。以后接后端时只替换这一层。
type Data = {
  records: RecordItem[]
  d: Derived
  decisions: Record<string, Decision>
  decide: (id: string, decision: Decision | null) => void
  notes: Note[]
  setNotes: (fn: (n: Note[]) => Note[]) => void
  folders: Folder[]
  setFolders: (fn: (f: Folder[]) => Folder[]) => void
  archive: ArchiveEntry[]
}

const DataContext = createContext<Data | null>(null)

// 把一处改动的事件写到记录上，返回新的记录列表
function applyEffect(records: RecordItem[], c: Change, d: Decision): RecordItem[] {
  const text = d.edited ?? c.after
  const touch = (r: RecordItem): RecordItem => ({ ...r, updated: "刚刚" })
  switch (c.effect.type) {
    case "setDetail":
      return records.map((r) => (r.id === c.target ? touch({ ...r, detail: text }) : r))
    case "setKeyPoint": {
      const index = c.effect.index
      return records.map((r) =>
        r.id === c.target ? touch({ ...r, keyPoints: r.keyPoints.map((k, i) => (i === index ? { ...k, text } : k)) }) : r,
      )
    }
    case "move": {
      const parent = c.effect.parent
      return records.map((r) => (r.id === c.target ? touch({ ...r, parent }) : r))
    }
    case "createRecord":
      return [...records, c.effect.record]
    case "choose":
      return records
  }
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [records, setRecords] = useState(RECORDS)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [notes, setNotes] = useState(NOTES)
  const [folders, setFolders] = useState(FOLDERS)
  // 接受前目标记录的样子，撤回时只恢复这一条（只追加的真实系统里，撤回是追加一条反向事件）
  const before = useRef<Record<string, RecordItem | undefined>>({})

  const d = useMemo(() => derive(records, RELATIONS), [records])

  const decide = (id: string, decision: Decision | null) => {
    const change = CHANGES.find((c) => c.id === id)
    if (!change) return
    if (decision?.state === "accepted") {
      setRecords((rs) => {
        before.current[id] = rs.find((r) => r.id === change.target)
        return applyEffect(rs, change, decision)
      })
    } else if (!decision && id in before.current) {
      const prev = before.current[id]
      delete before.current[id]
      setRecords((rs) =>
        change.effect.type === "createRecord"
          ? rs.filter((r) => r.id !== (change.effect as { record: RecordItem }).record.id)
          : rs.map((r) => (prev && r.id === prev.id ? prev : r)),
      )
    }
    setDecisions((prev) => {
      const next = { ...prev }
      if (decision) next[id] = decision
      else delete next[id]
      return next
    })
  }

  const value: Data = { records, d, decisions, decide, notes, setNotes, folders, setFolders, archive: ARCHIVE }
  return <DataContext.Provider value={value}>{children}</DataContext.Provider>
}

export function useData() {
  const ctx = useContext(DataContext)
  if (!ctx) throw new Error("useData 必须在 DataProvider 内使用")
  return ctx
}

// 评审的派生状态：失效 = 依赖的改动被拒绝；已处理 = 有决定或已失效
export function useReviewState() {
  const { decisions } = useData()
  const invalid = (id: string) => (CHANGES.find((c) => c.id === id)?.deps ?? []).some((dep) => decisions[dep]?.state === "rejected")
  const done = (id: string) => !!decisions[id] || invalid(id)
  const pending = CHANGES.filter((c) => !done(c.id))
  const keyPending = pending.filter((c) => c.kind === "choice" || c.kind === "meaning")
  return { invalid, done, pending, keyPending }
}
