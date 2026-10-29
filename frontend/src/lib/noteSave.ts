export type NoteDraft = { title: string; blocks: unknown[] }
export type NoteSaveStatus = { state: "saved" | "saving" | "error" | "conflict"; reason?: string }
type SaveReply = { ok: boolean; errors?: readonly { code: string; reason: string }[] }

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

  const flush = (): Promise<void> => {
    if (active) return active
    if (!draft || conflict) return Promise.resolve()
    active = Promise.resolve().then(async () => {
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
        if (!result.ok) {
          draft ??= next // 保存期间又编辑过时，保留更晚的那份
          conflict = result.errors?.some((error) => error.code === "STALE_READ") ?? false
          changed({ state: conflict ? "conflict" : "error", reason: result.errors?.[0]?.reason ?? "保存失败" })
          return
        }
        revision += 1
        if (!draft) changed({ state: "saved" })
      }
    }).finally(() => { active = undefined })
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
