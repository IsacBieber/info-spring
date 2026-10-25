// 示例数据。后端接上之前，界面全部从这里取数；结构按“事件 + 派生”设计，
// 这里存的是“当前状态”的快照，派生值在 lib/derive.ts 里算。

export type Trust = "ok" | "none" | "disputed"

export type KeyPoint = { text: string; cite?: string }

export type RecordItem = {
  id: string
  parent: string | null
  root?: boolean
  title: string
  purpose: string
  state?: { goal: string; progress: string }
  keyPoints: KeyPoint[]
  detail: string
  original?: string // 原始记录，[[key]] 标出引文结束位置
  cites?: Record<string, string>
  trust: Trust
  decision?: boolean
  supersededBy?: string
  updated: string
}

export type Relation = { from: string; to: string; type: "supports" | "contradicts" | "supersedes" }

export type HistoryEntry = { at: string; what: string; by: string; note?: string }

export type Note = { id: string; title: string; updated: string; folderId: string | null; blocks?: unknown[] }

export type Folder = { id: string; name: string; parent: string | null }

export type ChangeKind = "choice" | "meaning" | "structure" | "wording"

export type Change = {
  id: string
  kind: ChangeKind // 由程序在提出改动时判定，不靠 Agent 声明
  target: string
  summary: string // 一句话说清改了什么
  before: string
  after: string
  why: string
  cite?: string
  problem?: string // 程序检查发现的问题；没有则表示检查通过
  deps?: string[]
  effect: ChangeEffect // 接受后写入的事件
  choice?: { a: string; b: string } // 涉及你的决定：两条决定二选一
}

// 改动接受后对应的事件。写回逻辑只按 type 处理，不针对具体改动特判。
export type ChangeEffect =
  | { type: "setDetail" } // 详细内容改为 after（或你修改后的文字）
  | { type: "setKeyPoint"; index: number } // 第 index 条关键结论改为 after
  | { type: "move"; parent: string } // 移到 parent 下
  | { type: "createRecord"; record: RecordItem } // 新建一条记录
  | { type: "choose" } // 在两条决定中选一条，只记录你的选择

export const isTextEffect = (e: ChangeEffect) => e.type === "setDetail" || e.type === "setKeyPoint"

export type ChangeKindInfo = { kind: ChangeKind; title: string; desc: string; key: boolean }

export type ReviewRun = { startedAt: string; finishedAt: string; checked: number; total: number }

export const RECORDS: RecordItem[] = [
  {
    id: "is", parent: null, root: true, title: "Info Spring 重新设计",
    purpose: "把知识库重做成：你决定存什么，Agent 记录，新窗口沿有效记录读全文接上，空闲时自动复核。",
    state: { goal: "做出一个人读着轻松、Agent 接得上、错误能被复核发现的本地知识库。", progress: "需求、职责分配、变化矩阵、前端页面说明已定稿；正在用 React + shadcn 做正式前端。" },
    keyPoints: [], detail: "", trust: "none", updated: "10-25 18:40",
  },
  {
    id: "req", parent: "is", title: "需求梳理", purpose: "确定使用节奏、写入格式和网页分区。",
    keyPoints: [
      { text: "沉淀由你决定，Agent 照做", cite: "q1" },
      { text: "原文永不修改，可读版可以反复改写", cite: "q2" },
      { text: "网页收成首页、笔记、资料、评审四个分区", cite: "q3" },
    ],
    detail: "这一组记录来自 10 月 25 日的讨论。核心判断是：这不是任务管理，而是记录做事过程中发生的事，之后能从某条记录接着出发。",
    original: "用户：我自己觉得重要的东西，我会主动把它沉淀进去。[[q1]]\n用户：原文照搬进去确实是没错。[[q2]]\n讨论结论：首页、笔记、资料、评审，外加设置。[[q3]]",
    cites: { q1: "我自己觉得重要的东西，我会主动把它沉淀进去。", q2: "原文照搬进去确实是没错。", q3: "首页、笔记、资料、评审，外加设置。" },
    trust: "ok", updated: "10-25 14:02",
  },
  {
    id: "req-rhythm", parent: "req", title: "使用节奏：平时记录，空闲时复核",
    purpose: "说明谁在什么时候做什么。",
    keyPoints: [{ text: "平时：你说“存进 Spring”，Agent 照做" }, { text: "空闲时：换一个更会表达的模型连续复核，可中断续跑" }, { text: "之后：在评审页逐处接受或拒绝" }],
    detail: "复核可以在周末连续跑 48 小时，也可以在某个晚上跑一夜；没查完下次接着查。", trust: "ok", updated: "10-25 13:20",
  },
  {
    id: "req-format", parent: "req", title: "写入格式：四个位置", decision: true,
    purpose: "让模型在能力范围内写得有条理，人读前三块就知道要不要往下看。",
    keyPoints: [{ text: "标题、这是在做什么、关键结论、详细内容" }, { text: "关键结论三到五条，对应 400 字摘要上限" }],
    detail: "依据与不确定性由来源关系和可信状态承担，不另加栏位。", trust: "ok", updated: "10-25 15:05",
  },
  {
    id: "req-limit", parent: "req", title: "摘要不设硬上限，按内容长度给比例", decision: true,
    purpose: "避免 400 字硬上限逼模型过度压缩。",
    keyPoints: [{ text: "硬上限是晦涩的直接原因之一" }, { text: "按正文长度给摘要比例" }],
    detail: "这条与“写入格式：四个位置”里的 400 字上限相冲突，两条都是你的决定。", trust: "disputed", updated: "10-25 15:30",
  },
  {
    id: "req-web-old", parent: "req", title: "网页保留现有十个页面", supersededBy: "req-web",
    purpose: "早期设想。", keyPoints: [{ text: "首页、笔记、任务、知识、图、搜索、变化、复核、维护、设置" }],
    detail: "已被“网页收成四个分区”取代。", trust: "none", updated: "10-25 11:10",
  },
  {
    id: "req-web", parent: "req", title: "网页收成四个分区",
    purpose: "把重复和耦合的页面合并，保持干净。",
    keyPoints: [{ text: "任务、知识、关系图、搜索合成“资料”" }, { text: "维护、待复核、变化记录合成“评审”" }, { text: "笔记是独立的专注写作空间" }],
    detail: "资料页按宽度自适应：宽屏左目录右正文，中宽目录收成抽屉。看图时图占主区。", trust: "ok", updated: "10-25 15:48",
  },
  {
    id: "theory", parent: "is", title: "理论对照", purpose: "已有理论里哪些用得上，各支撑什么机制。",
    keyPoints: [{ text: "约二十条用得上，集中在数学稿和统一理论前半部分" }, { text: "统计界、动态规划、可行域等暂不需要" }],
    detail: "理论当作设计必须遵守的规则，不是要实现的功能清单。", trust: "ok", updated: "10-25 16:10",
  },
  {
    id: "th-summary", parent: "theory", title: "固定长度摘要回答不了任意细节",
    purpose: "说明新窗口为什么要读有效记录的全文，而不是只读摘要。",
    keyPoints: [{ text: "n 比特的历史有 2ⁿ 种，B 比特的摘要最多 2ᴮ 种", cite: "m1" }, { text: "n > B 时，必有两段不同的历史被压成同一个摘要", cite: "m2" }],
    detail: "这是数学稿命题 9 的计数论证。接续能力 = 当前工作状态 + 版本化索引 + 按需恢复原始材料。",
    original: "命题 9：只保留 B 比特、不允许访问外部历史，不能保证回答任意长度历史中的所有精确细节。取所有 n 比特历史，n>B，共 2^n 种；摘要最多 2^B 种。[[m1]] 至少两份不同历史得到同一摘要。[[m2]]",
    cites: { m1: "取所有 n 比特历史，n>B，共 2^n 种；摘要最多 2^B 种。", m2: "至少两份不同历史得到同一摘要。" },
    trust: "ok", updated: "10-25 16:02",
  },
  {
    id: "th-q", parent: "theory", title: "维护会改错：错误率极限 q/(p+q)",
    purpose: "说明复核的改动为什么要经过评审，而不是直接覆盖。",
    keyPoints: [{ text: "纠错概率 p、误改概率 q 时，错误率趋于 q/(p+q)" }, { text: "复核次数再多也降不到零" }],
    detail: "e∞=q/(p+q)，p=.5 q=.01→≈1.96%，多复核≠归零", trust: "ok", updated: "10-24 07:15",
  },
  {
    id: "th-sample", parent: "theory", title: "只抽查 k 项会漏掉错误",
    purpose: "说明复核为什么全量遍历，不抽样。",
    keyPoints: [{ text: "N 项里只藏一个错误时，漏检概率是 1 − k/N" }],
    detail: "40 项里只查 10 项，有 75% 的概率漏掉唯一的错误。", trust: "ok", updated: "10-24 18:01",
  },
  {
    id: "duty", parent: "is", title: "职责分配", purpose: "每项需求中程序、人、Agent 各保证什么。",
    keyPoints: [{ text: "按条目算，程序约九成，Agent 约一成" }, { text: "Agent 只剩写清楚、定性判断、读懂三件事" }],
    detail: "分配顺序：程序能确定的交给程序；人扫一眼能发现的交给人；只有需要理解内容的才交给 Agent。", trust: "ok", updated: "10-25 15:40",
  },
  {
    id: "duty-ask", parent: "duty", title: "必须问人的三条规则", decision: true,
    purpose: "规定 Agent 什么时候必须停下来问你。",
    keyPoints: [{ text: "覆盖你亲手改过的内容" }, { text: "改变或取代你明确做的决定" }, { text: "两条你都确认过的记录发生矛盾" }],
    detail: "你在时，Agent 在聊天里问一句；你不在时，转成评审项。", trust: "ok", updated: "10-25 15:12",
  },
  {
    id: "matrix", parent: "is", title: "信息分类与变化矩阵", purpose: "一个东西变了会带动什么。",
    keyPoints: [{ text: "信息只有事件和派生两类" }, { text: "10 种事件 × 6 个方向，格子填满即完备" }],
    detail: "Agent 只能追加事件，当前状态全部由程序从事件算出。", trust: "ok", updated: "10-25 16:30",
  },
  {
    id: "mx-nopause", parent: "matrix", title: "取消“暂停”和“阻塞”状态", decision: true,
    purpose: "能算出来的就不存。",
    keyPoints: [{ text: "暂停改为派生的“最近活动时间”" }, { text: "需要设置的状态越少，可能的冲突越少" }],
    detail: "原来“给暂停的任务记进展要先恢复”这条规则随之消失。", trust: "ok", updated: "10-25 16:20",
  },
  {
    id: "ksim", parent: null, root: true, title: "KSim 性能校准（示例数据）",
    purpose: "比较配置 P 对延迟的影响。以下数字为演示用，不是真实实验。",
    state: { goal: "确认配置 P 在哪些场景下降低延迟。", progress: "预热场景测过一次，冷启动测过一次，结论相反。下一步：重复实验。" },
    keyPoints: [], detail: "", trust: "none", updated: "10-23 18:20",
  },
  {
    id: "ks-run1", parent: "ksim", title: "预热场景下 P 使延迟从 120 降到 100 cycles",
    purpose: "记录第一次运行的结果和条件。",
    keyPoints: [{ text: "版本 V1、场景 S、预热后各运行一次", cite: "r1" }, { text: "P=0 时 120 cycles，P=1 时 100 cycles", cite: "r2" }, { text: "冷启动尚未测试", cite: "r3" }],
    detail: "V1/S/预热 P0→P1: 120→100c (−16.7%), n=1, 冷启未测",
    original: "运行记录 run-0412：版本 V1、场景 S、预热后运行；[[r1]]P=0 时 120 cycles，P=1 时 100 cycles，各测一次。[[r2]]\n讨论备注：冷启动尚未测试；不得据此宣布所有场景更快。[[r3]]",
    cites: { r1: "版本 V1、场景 S、预热后运行；", r2: "P=0 时 120 cycles，P=1 时 100 cycles，各测一次。", r3: "冷启动尚未测试；不得据此宣布所有场景更快。" },
    trust: "ok", updated: "10-23 17:02",
  },
  {
    id: "ks-cold", parent: "ksim", title: "冷启动下 P 使延迟从 120 升到 140 cycles",
    purpose: "记录冷启动场景的结果。", keyPoints: [{ text: "同版本 V1，冷启动各运行一次" }, { text: "P=0 时 120 cycles，P=1 时 140 cycles" }],
    detail: "与预热场景的结论方向相反。", trust: "ok", updated: "10-23 18:10",
  },
  {
    id: "ks-summary", parent: "ksim", title: "开启 P 后性能提升",
    purpose: "Agent 写的阶段结论。", keyPoints: [{ text: "开P性能+20%，适用全部场景" }],
    detail: "开P性能+20%，适用全部场景", trust: "disputed", updated: "10-23 18:20",
  },
  {
    id: "orph1", parent: null, title: "Scion 以变更集为单位",
    purpose: "Anthropic 内部替换 Git 的系统，存的是被改动的文件列表。",
    keyPoints: [{ text: "和我们“存相对于原库的改动”是同一个思路" }],
    detail: "不对外开放，规模问题与我们无关，只借鉴变更集思想。", trust: "none", updated: "10-25 15:58",
  },
]

export const RELATIONS: Relation[] = [
  { from: "th-summary", to: "req-rhythm", type: "supports" },
  { from: "th-q", to: "duty-ask", type: "supports" },
  { from: "th-sample", to: "req-rhythm", type: "supports" },
  { from: "ks-run1", to: "ks-summary", type: "supports" },
  { from: "ks-cold", to: "ks-summary", type: "contradicts" },
  { from: "req-format", to: "req-limit", type: "contradicts" },
  { from: "req-web", to: "req-web-old", type: "supersedes" },
]

export const HISTORY: Record<string, HistoryEntry[]> = {
  "ks-run1": [
    { at: "10-23 17:02", what: "新建", by: "千问 3.8 Flash Next", note: "你说“把这次运行存进 Spring”" },
    { at: "10-23 17:05", what: "收录原始记录", by: "程序", note: "运行记录 run-0412" },
  ],
  "ks-summary": [
    { at: "10-23 18:20", what: "新建", by: "千问 3.8 Flash Next", note: "Agent 主动沉淀的阶段结论" },
    { at: "10-23 18:21", what: "变为有争议", by: "程序", note: "与“冷启动下 P 使延迟升到 140”存在矛盾关系" },
  ],
  "req-web": [
    { at: "10-25 15:48", what: "新建", by: "Claude" },
    { at: "10-25 15:48", what: "取代旧记录", by: "Claude", note: "取代“网页保留现有十个页面”" },
  ],
}

export const FOLDERS: Folder[] = [
  { id: "f-work", name: "工作", parent: null },
  { id: "f-ksim", name: "KSim 校准", parent: "f-work" },
  { id: "f-ideas", name: "想法", parent: null },
]

export const NOTES: Note[] = [
  { id: "n1", title: "要先看的", updated: "10-25 17:30", folderId: "f-ksim" },
  { id: "n2", title: "shadcn 可以用", updated: "10-25 17:12", folderId: "f-ideas" },
  { id: "n3", title: "随手记", updated: "10-24 22:05", folderId: null },
]

export const REVIEW_RUN: ReviewRun = { startedAt: "10-25 20:00", finishedAt: "10-27 03:12", checked: 18, total: 18 }

// 按改动的性质分组，越靠前越关键
export const CHANGE_KINDS: ChangeKindInfo[] = [
  { kind: "choice", title: "涉及你的决定", desc: "碰到你明确做的决定或你亲手改过的内容，等你定。", key: true },
  { kind: "meaning", title: "含义变动", desc: "内容的意思变了，确认改得对。", key: true },
  { kind: "structure", title: "记录位置变动", desc: "记录被移动或归进新分组，内容不变。", key: false },
  { kind: "wording", title: "文字润色", desc: "意思不变，只是说得更清楚；数字、否定词和条件已核对。", key: false },
]

export const CHANGES: Change[] = [
  {
    id: "c3", kind: "meaning", target: "ks-summary", effect: { type: "setDetail" },
    summary: "把“性能提升 20%”改为“延迟下降约 16.7%”",
    before: "开P性能+20%，适用全部场景", after: "开启 P 后，延迟下降约 16.7%，适用于全部场景。",
    why: "原记录是缩写，改成完整句子时重新算了百分比。", problem: "数字变了：20 → 16.7",
  },
  {
    id: "c4", kind: "meaning", target: "ks-summary", effect: { type: "setKeyPoint", index: 0 },
    summary: "把“适用全部场景”改为只在预热场景测过",
    before: "开P性能+20%，适用全部场景", after: "开P性能+20%，只在预热场景测过一次；冷启动下延迟反而从 120 升到 140 cycles",
    why: "原始记录明确写着不得宣布所有场景更快，冷启动的记录也相反。", cite: "冷启动尚未测试；不得据此宣布所有场景更快。",
  },
  {
    id: "c7", kind: "choice", target: "req-limit", effect: { type: "choose" },
    summary: "两条你的决定冲突：摘要要不要设 400 字上限",
    before: "", after: "", why: "两条都是你明确做的决定，Agent 不能替你选。",
    choice: { a: "保留 400 字上限（写入格式：四个位置）", b: "不设硬上限，按内容长度给比例" },
  },
  {
    id: "c5", kind: "structure", target: "req",
    effect: {
      type: "createRecord",
      record: { id: "req-webdesign", parent: "req", title: "网页设计", purpose: "网页相关的记录归在这里。", keyPoints: [], detail: "", trust: "none", updated: "刚刚" },
    },
    summary: "在“需求梳理”下新建主题“网页设计”",
    before: "“需求梳理”下直接挂着 6 条记录", after: "新建主题记录“网页设计”，挂在“需求梳理”下",
    why: "直接子节点过多，网页相关的记录可以归到一个主题下。",
  },
  {
    id: "c6", kind: "structure", target: "req-web", deps: ["c5"], effect: { type: "move", parent: "req-webdesign" },
    summary: "把“网页收成四个分区”移到“网页设计”下",
    before: "挂在“需求梳理”下", after: "挂在“网页设计”下", why: "归到新主题下。",
  },
  {
    id: "c1", kind: "wording", target: "ks-run1", effect: { type: "setDetail" },
    summary: "把运行记录的缩写改成完整句子",
    before: "V1/S/预热 P0→P1: 120→100c (−16.7%), n=1, 冷启未测",
    after: "在版本 V1、场景 S 预热后各运行一次：P=0 时延迟 120 cycles，P=1 时 100 cycles，下降约 16.7%。冷启动尚未测试。",
    why: "原文是一串缩写，人读不懂。",
  },
  {
    id: "c2", kind: "wording", target: "th-q", effect: { type: "setDetail" },
    summary: "给公式补上符号含义",
    before: "e∞=q/(p+q)，p=.5 q=.01→≈1.96%，多复核≠归零",
    after: "如果每次复核纠正错误的概率是 p，把正确内容改错的概率是 q，长期错误率会稳定在 q/(p+q)。例如 p=0.5、q=0.01 时约为 1.96%。复核次数再多也降不到零。",
    why: "公式没有解释符号含义。",
  },
  {
    id: "c8", kind: "structure", target: "orph1", effect: { type: "move", parent: "theory" },
    summary: "把“Scion 以变更集为单位”挂到“理论对照”下",
    before: "没有挂在任何树上", after: "挂在“理论对照”下", why: "内容是在为变更集设计找依据。",
  },
]

export type ArchiveEntry = { id: string; ok: boolean; title: string; at: string; reason?: string; tries?: number }

export const ARCHIVE: ArchiveEntry[] = [
  { id: "a1", ok: true, title: "信息分类与变化矩阵", at: "16:30" },
  { id: "a2", ok: false, title: "摘要不设硬上限", at: "15:28", reason: "关键结论缺少原始记录里的出处", tries: 2 },
  { id: "a3", ok: true, title: "摘要不设硬上限，按内容长度给比例", at: "15:30" },
  { id: "a4", ok: true, title: "必须问人的三条规则", at: "15:12" },
]

// 库里另外几棵树，只用于看首页列表在树多时的样子
export const OTHER_TREES = [
  { title: "中文检索方案验证", progress: "短词检索已通过 12 个样例；下一步补两个反例。", updated: "10-24 19:02" },
  { title: "Agent 接入示例", progress: "ENTRY 已放进全局指令；四个场景的 skill 待写。", updated: "10-24 11:40" },
  { title: "周报素材", progress: "本周三条进展已归档。", updated: "10-23 09:15" },
]

// 示例笔记的初始正文（BlockNote 块）
export const NOTE_STARTERS: Record<string, unknown[]> = {
  n1: [
    { type: "heading", props: { level: 2 }, content: "评审时先看涉及你的决定和含义变动" },
    { type: "paragraph", content: "KSim 冷启动那条，要不要重做实验？" },
    { type: "checkListItem", content: "重跑冷启动，各三次" },
  ],
  n2: [{ type: "paragraph", content: "组件直接复制进项目，不当依赖。React + Tailwind。" }],
  n3: [{ type: "paragraph", content: "" }],
}
