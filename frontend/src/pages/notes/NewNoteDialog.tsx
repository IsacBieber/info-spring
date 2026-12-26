import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { BlockNoteEditor } from "@blocknote/core"
import { BookOpen, CalendarRange, FileUp, FlaskConical, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { noteSchema } from "@/lib/noteSchema"
import { inspectNote } from "@/lib/noteDocument"
import { copyBlocks, splitImport, templates } from "@/lib/noteTemplates"
import { hasLocalDraft } from "@/lib/noteSessions"
import { protectChanges } from "@/lib/leaveGuard"
import { useNoteNameInput } from "@/lib/noteComposition"
import { isCompositionKey } from "@/lib/noteInput"
import { useUi } from "@/state/ui"
import { folderLabel, useNotes } from "./useNotes"

type Mode = "templates" | "copy" | "import"
const icons = [Users, FlaskConical, CalendarRange, BookOpen]
const field = "w-full rounded-lg border bg-card px-3 py-2 text-list text-foreground focus:border-ring outline-none"

export function NewNoteDialog({ initial }: { initial: Mode }) {
  const { notebook } = useUi()
  const { notes, note, folders, target, create } = useNotes()
  const [mode, setMode] = useState(initial)
  const [template, setTemplate] = useState(0)
  const [source, setSource] = useState(note?.id ?? notes[0]?.id ?? "")
  const [reset, setReset] = useState(true)
  const [folder, setFolder] = useState(target ?? "")
  const [file, setFile] = useState<File>()
  const [input, setInput] = useState<ReturnType<typeof splitImport>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const sourceNote = notes.find((n) => n.id === source)
  // 同一次提交发生断线时保留生成的块 ID，避免重试时把同一篇正文当作新笔记。
  const prepared = useRef<unknown[] | undefined>(undefined)
  const sourceRev = mode === "copy" ? sourceNote?.rev : undefined
  useEffect(() => { prepared.current = undefined }, [mode, template, source, sourceRev, reset, input])
  const suggested =
    mode === "templates"
      ? templates[template].title
      : mode === "copy"
        ? (sourceNote?.title || "无标题笔记") + " · 副本"
        : (input?.title ?? "")
  const [title, setTitle] = useState<string>()
  const { ref: titleRef, choosing } = useNoteNameInput(setTitle)
  const [delivery, setDelivery] = useState<"draft" | "unconfirmed" | "confirmed">("draft")
  // 浏览模板本身不产生草稿。写入确认后不必等列表刷新。
  const titleChanged = title !== undefined && title !== suggested
  const dirty = delivery !== "confirmed" && (delivery === "unconfirmed" || titleChanged || (mode === "import" && !!input))
  useLayoutEffect(() => {
    if (dirty) return protectChanges("note")
  }, [dirty])
  const fileRef = useRef<HTMLInputElement>(null)
  const close = () => notebook.setComposer(null)
  const cancel = () => {
    if (busy) return
    if (titleChanged && !window.confirm("新建笔记的标题还没有确认保存，放弃这次填写吗？")) return
    close()
  }

  async function load(selected?: File) {
    if (!selected) return
    setInput(undefined)
    setError("")
    setFile(selected)
    setTitle(undefined)
    if (!/\.(md|markdown|txt)$/i.test(selected.name)) {
      setError("请选择 Markdown 或 TXT 文件")
      return
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer())
      if (fileRef.current?.files?.[0] !== selected) return
      if (!text.trim()) {
        setError("文件内容为空")
        return
      }
      setInput(splitImport(selected.name, text))
    } catch {
      if (fileRef.current?.files?.[0] === selected) setError("无法读取，请确认文件采用 UTF-8 编码")
    }
  }

  async function submit() {
    if (busy || choosing) return
    setError("")
    setBusy(true)
    try {
      let blocks: unknown[]
      if (mode === "copy") {
        if (!sourceNote) {
          setError("请选择一篇笔记")
          return
        }
        if (hasLocalDraft(sourceNote.id, sourceNote.rev)) {
          setError("来源有未保存的修改，请先完成保存")
          return
        }
        blocks = prepared.current ?? copyBlocks(sourceNote.blocks, reset)
      } else if (mode === "templates") blocks = prepared.current ?? copyBlocks(templates[template].blocks, false)
      else {
        if (!input) return
        if (prepared.current) blocks = prepared.current
        else if (input.markdown) {
          const parser = BlockNoteEditor.create({ schema: noteSchema, _headless: true })
          blocks = await parser.tryParseMarkdownToBlocks(input.body)
        } else
          blocks = copyBlocks(
            input.body.split("\n").map((content) => ({ type: "paragraph", content })),
            false,
          )
      }
      prepared.current = blocks
      setDelivery("unconfirmed")
      const draft = { title: (title ?? suggested).trim(), blocks }
      if (await create(folder || null, draft, () => setDelivery("confirmed"))) close()
    } catch {
      setError("无法创建这篇笔记，请检查来源内容后重试")
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) cancel()
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[570px]" showCloseButton={!busy}
        onEscapeKeyDown={e => { if (isCompositionKey(e, choosing)) e.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>新建笔记</DialogTitle>
          <DialogDescription>选择起点，创建一篇独立的笔记。原笔记和文件会保留。</DialogDescription>
        </DialogHeader>
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          <div className="flex rounded-lg bg-muted p-1">
            {(["templates", "copy", "import"] as const).map((m, i) => (
              <button
                key={m}
                aria-pressed={mode === m}
                className="flex-1 rounded-md py-1.5 text-meta text-muted-foreground aria-pressed:bg-card aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs"
                onClick={() => {
                  setMode(m)
                  setTitle(undefined)
                  setError("")
                }}
              >
                {["内置模板", "沿用笔记", "导入文件"][i]}
              </button>
            ))}
          </div>
          {mode === "templates" ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {templates.map((t, i) => {
                  const Icon = icons[i]
                  return (
                    <button
                      key={t.title}
                      aria-pressed={template === i}
                      onClick={() => {
                        setTemplate(i)
                        setTitle(undefined)
                      }}
                      className="flex flex-col items-center gap-2.5 rounded-lg border bg-card px-3 py-4 text-list hover:border-ring aria-pressed:border-ring aria-pressed:bg-accent aria-pressed:text-accent-foreground"
                    >
                      <Icon size={19} />
                      {t.title}
                    </button>
                  )
                })}
              </div>
              <p className="text-meta text-muted-foreground">
                {inspectNote(templates[template].blocks).text.trim().split(/\n+/).join(" · ")}
              </p>
            </>
          ) : mode === "copy" ? (
            notes.length ? (
              <>
                <select
                  className={field}
                  aria-label="来源笔记"
                  value={source}
                  onChange={(e) => {
                    setSource(e.target.value)
                    setTitle(undefined)
                    setError("")
                  }}
                >
                  {notes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title || "无标题笔记"} · {folderLabel(folders, n.folderId)}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-2 text-list">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={reset}
                    onChange={(e) => setReset(e.target.checked)}
                  />
                  把副本中的待办重置为未完成
                </label>
              </>
            ) : (
              <p className="text-list text-muted-foreground">还没有可用的笔记。</p>
            )
          ) : (
            <>
              <label className="flex cursor-pointer flex-col items-center gap-1 overflow-hidden rounded-xl border border-dashed bg-card p-4 text-list hover:border-ring focus-within:border-ring">
                <FileUp size={21} className="mb-1 text-primary" />
                <span className="max-w-full truncate">{file?.name || "选择本地文件"}</span>
                <span className="text-meta text-muted-foreground">Markdown 或 TXT · UTF-8</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.markdown,.txt"
                  className="sr-only"
                  onChange={(e) => void load(e.target.files?.[0])}
                />
              </label>
              {input && (
                <p className="line-clamp-3 whitespace-pre-wrap break-all text-meta text-muted-foreground">
                  {input.body.slice(0, 240)}
                </p>
              )}
            </>
          )}
          <label className="block space-y-1 text-meta text-muted-foreground">
            <span>标题</span>
            <input
              ref={titleRef}
              className={field}
              value={title ?? suggested}
              placeholder="无标题笔记"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="block space-y-1 text-meta text-muted-foreground">
            <span>保存到</span>
            <select className={field} value={folder} onChange={(e) => setFolder(e.target.value)}>
              <option value="">最上级</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {folderLabel(folders, f.id)}
                </option>
              ))}
            </select>
          </label>
          {error && (
            <p role="alert" className="text-list text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={cancel}>
              取消
            </Button>
            <Button
              disabled={busy || choosing || (mode === "copy" && !sourceNote) || (mode === "import" && !input)}
              onClick={() => void submit()}
            >
              {busy ? "正在创建…" : choosing ? "请先确认或取消选字" : "创建并打开"}
            </Button>
          </div>
        </fieldset>
      </DialogContent>
    </Dialog>
  )
}
