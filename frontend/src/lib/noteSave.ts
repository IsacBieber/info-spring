export type NoteDraft = { title: string; blocks: unknown[] }
export type NoteSaveStatus = { state: "saved" | "pending" | "saving" | "error" | "conflict"; reason?: string; savedAt?: string }
type SaveReply = { ok: boolean; errors?: readonly { code: string; reason: string }[]; confirmedPrevious?: boolean }
type SaveRequest = NoteDraft & { note_id: string; base_rev: number; request_id: string; attempt: number }
type Receipt = { id: string; rev?: number; saved_at?: string; request_id?: string }

/** 同一个未确认版本沿用一个编号。只有属于这篇笔记和本次请求的回执才能推进保存队列。 */
export function createNoteWriter(
  id: string,
  send: (input: SaveRequest) => Promise<SaveReply & { result?: unknown }>,
  confirmed: (revision: number, savedAt?: string) => void,
) {
  let pending: string | undefined
  let serial = 0
  return async (revision: number, draft: NoteDraft): Promise<SaveReply> => {
    const retry = pending !== undefined
    const requestId = pending ??= crypto.randomUUID()
    const attempt = ++serial
    const reply = await send({ note_id: id, base_rev: revision, request_id: requestId, attempt, title: draft.title, blocks: draft.blocks })
    const body = reply.result as (Receipt & { attempt?: number; confirmed?: Receipt }) | undefined
    const previous = !reply.ok && retry && reply.errors?.some(e => e.code === "IDEMPOTENCY_CONFLICT")
      ? body?.confirmed : undefined
    const mismatched = { ok: false, errors: [{ code: "NETWORK", reason: "保存回执与本次请求不符，请重试" }] }
    if (body?.attempt !== undefined && body.attempt !== attempt) return mismatched
    if (!reply.ok && !previous) return { ok: false, errors: reply.errors ?? [] }
    const receipt = previous ?? body
    // 旧后台的成功回执可能没有编号和时间。恢复上一稿必须有完整的编号和版本证明。
    const legacy = !previous && body?.request_id === undefined && body?.attempt === undefined
    if (!receipt || receipt.id !== id || ((!legacy || receipt.rev !== undefined) && receipt.rev !== revision + 1) ||
        (!legacy && (receipt.request_id !== requestId || body?.attempt !== attempt || typeof receipt.saved_at !== "string"))) {
      return mismatched
    }
    pending = undefined
    confirmed(revision + 1, receipt.saved_at)
    return previous ? { ok: false, confirmedPrevious: true } : { ok: true }
  }
}

/** 保存时间用服务端确认的版本时间。旧后台没有返回该字段时，宁可暂时省略。 */
export function saveClock(iso: string | undefined, now: Date) {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  const two = (n: number) => String(n).padStart(2, "0")
  const day = two(date.getMonth() + 1) + "-" + two(date.getDate())
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(":")
  const full = date.getFullYear() + "-" + day + " " + time
  const brief = date.toDateString() === now.toDateString() ? time :
    date.getFullYear() === now.getFullYear() ? day + " " + time : full
  return { full, brief }
}

/** 串行保存最新草稿。失败时保留草稿与版本号，冲突时停下，不能自动覆盖另一处的修改。 */
export function createNoteSaver(
  baseRev: number,
  save: (revision: number, draft: NoteDraft) => Promise<SaveReply>,
  changed: (status: NoteSaveStatus) => void,
) {
  let revision = baseRev
  let draft: NoteDraft | null = null
  let active: Promise<void> | undefined
  let conflict = false

  async function drain() {
    try {
      while (draft && !conflict) {
        const next = draft
        draft = null
        changed({ state: "saving" })
        let result: SaveReply
        try {
          result = await save(revision, next)
        } catch {
          result = { ok: false, errors: [{ code: "NETWORK", reason: "连不上 Info Spring 服务" }] }
        }
        if (result.confirmedPrevious) {
          // 上一稿确已写入。本次提交的稿子还没写入，优先保存等待期间更晚的编辑。
          revision += 1
          draft ??= next
          continue
        }
        if (!result.ok) {
          draft ??= next // 保存期间又编辑过时，保留更晚的那份
          conflict = result.errors?.some((error) => error.code === "STALE_READ") ?? false
          changed({ state: conflict ? "conflict" : "error", reason: result.errors?.[0]?.reason ?? "保存失败" })
          return
        }
        revision += 1
        if (!draft) changed({ state: "saved" })
      }
    } finally {
      // 和最后一次检查草稿在同一个微任务内交接。单独链 .finally() 会让
      // 紧跟保存回执的切页 flush 误用已经退出循环的请求。
      active = undefined
    }
  }

  const flush = (): Promise<void> => {
    if (active) return active
    if (!draft || conflict) return Promise.resolve()
    active = Promise.resolve().then(drain)
    return active
  }

  return {
    update(next: NoteDraft) {
      draft = next
      if (!conflict) changed({ state: "saving" })
    },
    flush,
  }
}
