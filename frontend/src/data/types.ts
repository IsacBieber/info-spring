// 界面用的数据形状。全部由 state/data.tsx 从后端接口（/api/snapshot 等）转换而来。

export type Trust = "ok" | "none" | "disputed"

export type Cite = { sourceId: string; quote: string }

export type KeyPoint = { id: string; text: string; cite?: Cite }

export type RecordItem = {
  id: string
  parent: string | null
  root?: boolean
  title: string
  purpose: string
  state?: { goal: string; progress: string }
  keyPoints: KeyPoint[]
  detail: string
  trust: Trust
  decision?: boolean
  supersededBy?: string
  updated: string
}

export type Relation = { id: string; from: string; to: string; type: "supports" | "contradicts" | "supersedes" | "cites" | "related" }

export type HistoryEntry = { at: string; what: string; by: string; note?: string }

export type Note = { id: string; title: string; updated: string; savedAt?: string; folderId: string | null; blocks: unknown[]; rev: number }

export type Folder = { id: string; name: string; parent: string | null }

// written = 写进去了；asked = 程序先问你（不是被拒，等你点头）；rejected = 被规则拒了
export type ArchiveEntry = {
  id: string
  status: "written" | "asked" | "rejected"
  titles: string[]
  at: string
  question?: { ask: string; answered: boolean }
  reason?: string
  tries: number
}

export type Source = { id: string; kind: string; locator: string; text: string }

// ---- 评审（后端 ops/queue.ts 的 ProposalView，原样使用） ----

export type ReviewGroup = "涉及你的决定" | "含义变动" | "位置变动" | "文字润色"

export type ProposalStatus = "待处理" | "已接受" | "已拒绝" | "已失效（被取代）" | "已失效（依赖被拒）" | "需重新检查" | "需先接受依赖"

export type DiffPart = { kind: "same" | "add" | "del"; text: string }

export type Proposal = {
  /** 信息无损的简介改写：被删的字在正文里还查得到。 */
  lossless: boolean
  /** 这条记录上只有这一处待处理改动，可以走快速通道整批接受。 */
  losslessBatch: boolean
  /** 由低风险分层自动生效，可随时撤回。 */
  autoApplied?: boolean
  proposal_id: string
  run_id: string
  target: string
  target_title: string
  kind: string
  group: ReviewGroup
  status: ProposalStatus
  dependencies: string[]
  seq: number
  summary: string
  reason: string
  cites: { source_id: string; quote: string }[]
  submitter: string
  /** 提出它的复核目标。 */
  goal: ReviewGoal
  check: { kind: "文字润色" | "含义变动"; findings: string[]; diff: DiffPart[][] } | null
  before: string | null
  after: string | null
  choice: { a: string; b: string } | null
  decided: { decision_id: string; decision: string; comment: string | null; auto?: boolean } | null
}

export type ReviewRun = {
  run_id: string
  started_at: string
  finished: boolean
  checked: number
  total: number
  last_activity: string
  proposals: number
  pending: number
  auto_applied?: number
  /** 这一轮选的目标和各自的进度（好读成体系按树算）。 */
  goals: { goal: ReviewGoal; checked: number; total: number }[]
}

export type ReviewGoal = "可信" | "好找" | "好读成体系"

export type ReviewGroupInfo = { group: ReviewGroup; desc: string; key: boolean }

// 按改动的性质分组，越靠前越关键（规则 G2）
export const REVIEW_GROUPS: ReviewGroupInfo[] = [
  { group: "涉及你的决定", desc: "碰到你明确做的决定或你亲手改过的内容，等你定。", key: true },
  { group: "含义变动", desc: "内容的意思变了，确认改得对。", key: true },
  { group: "位置变动", desc: "记录被移动或归进新分组，内容不变。", key: false },
  { group: "文字润色", desc: "意思不变，只是说得更清楚；数字、否定词和条件已核对。", key: false },
]

export const isOpenStatus = (s: ProposalStatus) => s === "待处理" || s === "需先接受依赖"
