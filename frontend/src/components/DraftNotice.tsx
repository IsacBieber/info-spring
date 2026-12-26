import { useEffect, useState, useSyncExternalStore } from "react"
import { AlertCircle } from "lucide-react"
import { otherDraft, subscribeDrafts } from "@/lib/noteSessions"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"

/** 换页后仍能找到本窗口的草稿。正常切页时短暂的自动保存不显示提示。 */
export function DraftNotice() {
  const { page, currentNote, notebook } = useUi()
  const current = page === "notes" && !notebook.view ? currentNote : undefined
  const id = useSyncExternalStore(subscribeDrafts, () => otherDraft(current))
  return id ? <Reminder key={id} id={id} /> : null
}

function Reminder({ id }: { id: string }) {
  const { page, go, setCurrentNote, notebook } = useUi()
  const { notes } = useData()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 1200)
    return () => window.clearTimeout(timer)
  }, [])
  if (!visible) return null

  const note = notes.find(n => n.id === id)
  const inTrash = page === "notes" && notebook.view === "trash" && !note
  const open = () => {
    if (page !== "notes") go("notes")
    else if (note) setCurrentNote(note.id)
    else notebook.setView("trash")
  }
  return <div role="status" className="flex shrink-0 items-center gap-2 border-b bg-muted/60 px-4 py-2 text-meta">
    <AlertCircle className="shrink-0 text-warning" size={16} aria-hidden />
    <span className="min-w-0 flex-1">
      {note && <strong className="mr-1.5 inline-block max-w-[35%] truncate align-bottom font-medium">{note.title || "无标题笔记"}</strong>}
      {inTrash ? "草稿仍在此窗口，恢复原笔记后可继续编辑" : "有草稿尚未确认保存，请勿刷新或关闭"}
    </span>
    {!inTrash && <button className="shrink-0 font-medium text-primary underline underline-offset-4" onClick={open}>
      {page !== "notes" ? "前往笔记" : note ? "查看草稿" : "查看回收站"}
    </button>}
  </div>
}
