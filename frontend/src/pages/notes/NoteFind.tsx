import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { CaseSensitive, ChevronDown, ChevronUp, Replace, X } from "lucide-react"
import { closeHistory } from "@tiptap/pm/history"
import { findText, replaceHits, type Hit } from "@/lib/noteFind"
import { Button } from "@/components/ui/button"
import { IconButton, type Ed } from "./Toolbar"

export function NoteFind({
  editor,
  withReplace,
  scroller,
  close,
}: {
  editor: Ed
  withReplace: boolean
  scroller: React.RefObject<HTMLDivElement | null>
  close: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [term, setTerm] = useState(() => editor.getSelectedText().split("\n")[0].slice(0, 256))
  const [replace, setReplace] = useState(withReplace)
  const [replacement, setReplacement] = useState("")
  const [sensitive, setSensitive] = useState(false)
  const [index, setIndex] = useState(0)
  const [doc, setDoc] = useState(() => editor.prosemirrorState.doc)
  useEffect(() => editor.onChange(() => setDoc(editor.prosemirrorState.doc)), [editor])
  useEffect(() => {
    setReplace(withReplace)
    input.current?.select()
  }, [withReplace])
  const hits = useMemo(() => findText(doc, term, sensitive), [doc, term, sensitive])
  const pos = Math.min(index, hits.length - 1)
  const current = hits[pos]
  function step(delta: number) {
    if (hits.length) setIndex((pos + delta + hits.length) % hits.length)
  }
  useLayoutEffect(() => {
    const view = editor.prosemirrorView
    const area = scroller.current
    if (!view || !area || !current || view.state.doc !== doc) return
    const rangeOf = ({ from, to }: Hit) => {
      const start = view.domAtPos(from, 1),
        end = view.domAtPos(to, -1)
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return range
    }
    const main = rangeOf(current)
    if (typeof Highlight !== "undefined" && CSS.highlights) {
      // 极常见的单字也可以逐个跳转。只为当前结果附近的命中创建 DOM Range。
      const nearby = hits.slice(Math.max(0, pos - 250), pos + 251).filter((item) => item !== current)
      CSS.highlights.set("note-found", new Highlight(...nearby.map(rangeOf)))
      CSS.highlights.set("note-current", new Highlight(main))
    }
    const box = main.getBoundingClientRect(),
      frame = area.getBoundingClientRect()
    if (box.top < frame.top + 20 || box.bottom > frame.bottom - 20)
      area.scrollTop += box.top - frame.top - frame.height / 3
    return () => {
      CSS.highlights?.delete("note-found")
      CSS.highlights?.delete("note-current")
    }
  }, [current, doc, hits, editor, scroller, pos])
  function apply(all: boolean) {
    const view = editor.prosemirrorView
    if (!view || !current || view.state.doc !== doc) return
    if (all && !window.confirm("将替换正文中匹配的 " + hits.length + " 处文字。可以一次撤销。继续吗？")) return
    const selected = all ? hits : [current]
    const tr = replaceHits(closeHistory(view.state.tr), selected, replacement)
    const start = all ? 0 : current.from + replacement.length
    const next = findText(tr.doc, term, sensitive)
    view.dispatch(tr)
    view.dispatch(closeHistory(view.state.tr))
    setIndex(
      Math.max(
        0,
        next.findIndex((hit) => hit.from >= start),
      ),
    )
  }
  return (
    <div
      className="space-y-1 border-b bg-background px-3 py-2 text-list"
      role="search"
      aria-label="文内查找与替换"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === "Escape") {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <div className="mx-auto flex max-w-3xl items-center gap-0.5">
        <IconButton label="显示替换" active={replace} onClick={() => setReplace(!replace)}>
          <Replace />
        </IconButton>
        <label className="flex min-w-0 flex-1 items-center gap-1 rounded-lg border bg-card px-2 py-1 focus-within:border-ring">
          <input
            ref={input}
            className="min-w-0 flex-1 outline-none"
            value={term}
            aria-label="查找正文"
            placeholder="查找正文"
            onChange={(e) => {
              setTerm(e.target.value)
              setIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {term && pos + 1 + " / " + hits.length}
          </span>
        </label>
        <IconButton
          label="区分大小写"
          active={sensitive}
          onClick={() => {
            setSensitive(!sensitive)
            setIndex(0)
          }}
        >
          <CaseSensitive />
        </IconButton>
        <IconButton label="上一处" onClick={() => step(-1)}>
          <ChevronUp />
        </IconButton>
        <IconButton label="下一处" onClick={() => step(1)}>
          <ChevronDown />
        </IconButton>
        <IconButton label="关闭查找" onClick={close}>
          <X />
        </IconButton>
      </div>
      {replace && (
        <div className="mx-auto flex max-w-3xl items-center gap-1 pl-8">
          <input
            className="min-w-0 flex-1 rounded-lg border bg-card px-2 py-1 outline-none focus:border-ring"
            aria-label="替换为"
            placeholder="替换为"
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
          />
          <Button size="sm" variant="outline" disabled={!current} onClick={() => apply(false)}>
            替换
          </Button>
          <Button size="sm" disabled={!current} onClick={() => apply(true)}>
            全部替换
          </Button>
        </div>
      )}
    </div>
  )
}
