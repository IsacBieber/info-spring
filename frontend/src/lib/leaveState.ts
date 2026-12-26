/** 每个页面独立管理未完成的编辑。返回的清理函数只解除本次保护。 */
export function createLeaveGuard(target: EventTarget, notePending: (active: boolean) => void) {
  const notes = new Set<symbol>()
  const reviews = new Set<symbol>()

  function warn(event: Event) {
    event.preventDefault()
    event.returnValue = true
  }

  return (kind: "note" | "review") => {
    const group = kind === "note" ? notes : reviews
    const token = Symbol()
    if (!notes.size && !reviews.size) target.addEventListener("beforeunload", warn)
    group.add(token)
    if (group === notes && notes.size === 1) notePending(true)
    return () => {
      if (!group.delete(token)) return
      if (group === notes && !notes.size) notePending(false)
      if (!notes.size && !reviews.size) target.removeEventListener("beforeunload", warn)
    }
  }
}
