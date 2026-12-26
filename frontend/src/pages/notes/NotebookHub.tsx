import { useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowDownWideNarrow,
  ArrowUpRight,
  Check,
  ChevronDown,
  Circle,
  FileText,
  Folder,
  Hash,
  LayoutTemplate,
  ListChecks,
  Plus,
  RotateCcw,
  Search,
  Star,
  Trash2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { ExpandButton } from "@/components/PaneButtons"
import { Button } from "@/components/ui/button"
import type { Note } from "@/data/types"
import { getJson, op, reasonOf } from "@/lib/api"
import { toggleTask, type NoteTask } from "@/lib/noteDocument"
import { hasLocalDraft } from "@/lib/noteSessions"
import type { NoteView } from "@/lib/notebook"
import { cn } from "@/lib/utils"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { folderAndDescendants, folderLabel, useNotes } from "./useNotes"

const views = [
  ["all", "笔记", FileText],
  ["tasks", "待办", ListChecks],
  ["trash", "回收站", Trash2],
] as const
const stages = ["未完成", "已完成", "全部"] as const
export function NotebookHub({ view }: { view: NoteView }) {
  const { notes, folders, noteLinks, loaded } = useData()
  const { notebook, setSearch } = useUi()
  const { note: active, open, create, compose, show, target } = useNotes()
  const [query, setQuery] = useState("")
  const [tag, setTag] = useState("")
  const [folder, setFolder] = useState("")
  const [expanded, setExpanded] = useState(false)
  const [stage, setStage] = useState<(typeof stages)[number]>("未完成")
  const [sort, setSort] = useState("最近编辑")
  const [limit, setLimit] = useState(50)
  const term = query.trim().toLowerCase()
  const scope = useMemo(() => (folder ? folderAndDescendants(folders, folder) : null), [folders, folder])
  const pinned = useMemo(() => new Set(notebook.pins), [notebook.pins])
  const { rows, tags } = useMemo(() => {
    const counts = new Map<string, number>()
    const list = []
    for (const note of notes) {
      if (sort === "仅看收藏" && !pinned.has(note.id)) continue
      const info = noteLinks.info.get(note.id)!
      if (scope && !scope.has(note.folderId ?? "")) continue
      if (view === "tasks" && !info.tasks.length) continue
      for (const label of info.tags) counts.set(label, (counts.get(label) ?? 0) + 1)
      if (tag && !info.tags.includes(tag)) continue
      const titleMatches = !term || note.title.toLowerCase().includes(term)
      const tasks =
        !titleMatches && view === "tasks" ? info.tasks.filter((t) => t.text.toLowerCase().includes(term)) : info.tasks
      if (view === "tasks" ? !tasks.length : !titleMatches && !info.text.toLowerCase().includes(term)) continue
      const visible = tasks.filter((t) => stage === "全部" || (stage === "已完成") === t.checked)
      list.push({ note, info, tasks, visible })
    }
    if (sort === "标题顺序") list.sort((a, b) => a.note.title.localeCompare(b.note.title, "zh-CN", { numeric: true }))
    if (sort === "字数最多") list.sort((a, b) => b.info.chars - a.info.chars)
    return { rows: list, tags: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])) }
  }, [notes, noteLinks, scope, tag, term, stage, sort, pinned, view])
  const total = rows.reduce((n, row) => n + row.tasks.length, 0)
  const done = rows.reduce((n, row) => n + row.tasks.filter((t) => t.checked).length, 0)
  const showing = view === "tasks" ? rows.filter((row) => row.visible.length > 0) : rows
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setLimit(50)
    scroller.current?.scrollTo(0, 0)
  }, [view, term, tag, folder, stage, sort])

  function change(next: NoteView) {
    if (view === "trash" || next === "trash") setQuery("")
    show(next)
  }
  function clear() {
    setQuery("")
    setFolder("")
    setTag("")
    setSort("最近编辑")
    setStage("全部")
  }
  if (!loaded) return <p className="p-8 text-list text-muted-foreground">正在打开笔记…</p>
  return (
    <div className="note-hub min-h-0 flex-1 overflow-y-auto" ref={scroller}>
      <div className="mx-auto max-w-[1080px] px-[clamp(16px,4.6cqw,60px)] pt-[clamp(20px,4cqw,44px)] pb-16">
        <div className="hub-heading mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {!active && <ExpandButton/>}
            <h1 className="text-title font-semibold">
              {view === "tasks" ? "待办清单" : view === "trash" ? "回收站" : "我的笔记"}
            </h1>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" aria-label="模板与导入" title="模板与导入" onClick={() => compose("templates")}>
              <LayoutTemplate />
              <span>模板与导入</span>
            </Button>
            <Button title={"建在 " + folderLabel(folders, target)} onClick={() => void create()}>
              <Plus />
              新建笔记
            </Button>
          </div>
        </div>
        <div className="hub-views mb-5 flex gap-6 border-b">
          {views.map(([id, label, Icon]) => (
            <button
              key={id}
              aria-label={label}
              aria-pressed={id === view}
              onClick={() => change(id)}
              className={cn(
                "-mb-px flex items-center gap-2 border-b-2 px-1 pb-3 text-list font-medium",
                id === view
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon size={17} />
              {label}
              {id === "all" && <span className="rounded-md bg-muted px-1.5 text-meta font-medium tabular-nums">{notes.length}</span>}
            </button>
          ))}
        </div>
        <div className="note-filters mb-3.5 flex flex-wrap gap-2.5">
          <label className="hub-search flex h-10 min-w-[160px] flex-1 items-center gap-2.5 rounded-lg border bg-background px-3 focus-within:border-ring focus-within:bg-card focus-within:ring-2 focus-within:ring-ring/20">
            <Search className="shrink-0 text-muted-foreground" size={17} />
            <input
              aria-label="在总览中搜索"
              className="min-w-0 flex-1 text-list outline-none"
              placeholder={view === "tasks" ? "搜索待办、笔记标题" : "搜索标题、正文"}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={e => {
                if (view === "all" && term && e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  setSearch({ notes: query.trim() })
                }
              }}
            />
            {view === "all" && term && <button className="shrink-0 rounded px-1 text-meta text-primary hover:bg-accent" title="用关键词和语义查找所有笔记" onClick={() => setSearch({ notes: query.trim() })}>搜全部笔记 ↵</button>}
            {query && (
              <button onClick={() => setQuery("")} aria-label="清空搜索">
                <X size={14} />
              </button>
            )}
          </label>
          {view !== "trash" && (
            <>
              <div className="hub-select">
                <Folder size={16}/>
                <select
                  aria-label="文件夹范围"
                  value={folder}
                  onChange={(e) => {
                    setFolder(e.target.value)
                    setTag("")
                  }}
                >
                  <option value="">所有文件夹</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {folderLabel(folders, f.id)}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14}/>
              </div>
              <div className="hub-select">
                <ArrowDownWideNarrow size={16}/>
                <select
                  aria-label="排序与收藏"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  {["最近编辑", "标题顺序", "字数最多", "仅看收藏"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <ChevronDown size={14}/>
              </div>
            </>
          )}
        </div>
        {view === "trash" ? (
          <Trash term={term} />
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-1.5">
              {tags.length || tag ? (
                <>
                  <button className="note-chip" aria-pressed={!tag} onClick={() => setTag("")}>
                    全部标签
                  </button>
                  {tags
                    .filter(([label], i) => expanded || i < 7 || label === tag)
                    .map(([label, n]) => (
                      <button
                        key={label}
                        className="note-chip"
                        aria-pressed={tag === label}
                        onClick={() => setTag(tag === label ? "" : label)}
                      >
                        <Hash size={12} />
                        <span className="max-w-40 truncate">{label}</span>
                        <span className="ml-0.5 text-[13px] tabular-nums">{n}</span>
                      </button>
                    ))}
                  {tag && !tags.some(([label]) => label === tag) && (
                    <button className="note-chip" aria-pressed onClick={() => setTag("")}>
                      #{tag}
                      <X size={12} />
                    </button>
                  )}
                  {tags.length > 7 && (
                    <button className="note-chip" onClick={() => setExpanded(!expanded)}>
                      {expanded ? "收起" : "更多"}
                      <ChevronDown size={12} />
                    </button>
                  )}
                </>
              ) : (
                <span className="text-meta text-muted-foreground">在正文输入 #标签 可以跨文件夹整理笔记。</span>
              )}
            </div>
            {view === "tasks" ? (
              <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex gap-0.5 rounded-lg bg-muted p-1">
                  {stages.map((s) => (
                    <button
                      key={s}
                      aria-pressed={s === stage}
                      onClick={() => setStage(s)}
                      className={cn(
                        "rounded-md px-3 py-1 text-meta",
                        s === stage ? "bg-card font-medium shadow-xs" : "text-muted-foreground",
                      )}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-3 text-meta text-muted-foreground">
                  <span className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-primary transition-[width]"
                      style={{ width: (total ? (100 * done) / total : 0) + "%" }}
                    />
                  </span>
                  完成 {done} / {total}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between border-b pb-3 text-meta text-muted-foreground">
                <span>{rows.length} 篇笔记</span>
                <button className="flex items-center gap-1.5 text-primary" onClick={() => change("tasks")}>
                  <ListChecks size={15} />
                  未完成 {total - done} 项<ArrowUpRight size={14} />
                </button>
              </div>
            )}
            {!showing.length && (
              <div className="py-12 text-center text-list text-muted-foreground">
                <p>
                  {view === "tasks"
                    ? total && done === total && stage === "未完成"
                      ? "待办都完成了。"
                      : "没有匹配的待办。行首输入 [] 再按空格可创建待办。"
                    : notes.length
                      ? "没有符合条件的笔记。"
                      : "新建第一篇笔记，或从 Markdown 文件开始。"}
                </p>
                {!!(term || tag || folder || sort !== "最近编辑" || (view === "tasks" && total)) && (
                  <button onClick={clear} className="mt-3 text-primary">
                    清除筛选
                  </button>
                )}
              </div>
            )}
            <div className="spring-enter" key={view}>
              {showing.slice(0, limit).map(({ note, info, visible }) =>
                view === "tasks" ? (
                  <TaskGroup key={note.id} note={note} tasks={visible} />
                ) : (
                  <div key={note.id} className="hub-row group relative flex items-start gap-2 border-b py-[17px]">
                    <button className="min-w-0 flex-1 rounded-lg text-left" onClick={() => open(note.id)}>
                      <span className="hub-row-title flex items-center gap-2">
                        <span className="truncate text-[18px] font-semibold leading-7 group-hover:text-primary">
                          {highlight(note.title || "无标题笔记", term)}
                        </span>
                        {info.tasks.length > 0 && (
                          <span className="flex shrink-0 items-center gap-1 rounded-md bg-muted px-1.5 text-[13px] text-muted-foreground tabular-nums">
                            <ListChecks size={14} />
                            {info.tasks.filter((t) => t.checked).length}/{info.tasks.length}
                          </span>
                        )}
                      </span>
                      <span className="mt-1.5 block truncate text-list text-muted-foreground">
                        {highlight(excerpt(info.text, term, info.tags), term)}
                      </span>
                      <span className="hub-row-meta mt-2.5 flex items-center gap-2 text-meta text-muted-foreground">
                        <Folder size={14} className="shrink-0" />
                        <span className="truncate">{folderLabel(folders, note.folderId)}</span>
                        {info.tags.slice(0, 3).map((t) => (
                          <span key={t} className="max-w-32 truncate rounded-md bg-accent/65 px-2 py-0.5 text-[13px] leading-5 text-accent-foreground">
                            #{t}
                          </span>
                        ))}
                        <span className="hub-time ml-auto shrink-0 tabular-nums">{note.updated}</span>
                      </span>
                    </button>
                    <button
                      title="置顶收藏"
                      aria-label={"收藏 " + (note.title || "无标题笔记")}
                      aria-pressed={pinned.has(note.id)}
                      onClick={() => notebook.togglePin(note.id)}
                      className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground/80 hover:bg-accent hover:text-primary aria-pressed:text-primary"
                    >
                      <Star size={17} className={pinned.has(note.id) ? "fill-current" : ""} />
                    </button>
                  </div>
                ),
              )}
            </div>
            {limit < showing.length && (
              <button className="mt-4 w-full text-list text-primary" onClick={() => setLimit(limit + 50)}>
                显示更多
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function highlight(text: string, term: string) {
  if (!term) return text
  const pos = text.toLowerCase().indexOf(term)
  if (pos < 0) return text
  return <>{text.slice(0, pos)}<mark className="rounded bg-quote text-foreground">{text.slice(pos, pos + term.length)}</mark>{text.slice(pos + term.length)}</>
}

function excerpt(text: string, term: string, tags: string[]) {
  // 默认摘要取开头的完整段落，避免把后面的章节、标签和待办连成一句。
  if (!term) {
    const lead = text.slice(0, 360).trim().split(/\n+/).map(line => {
      const words = line.trim().split(/\s+/)
      while (words.at(-1)?.startsWith("#") && tags.includes(words.at(-1)!.slice(1).toLowerCase())) words.pop()
      return words.join(" ")
    }).filter(Boolean)
    if (!lead.length) return text.slice(0, 180).trim() || "空白笔记"
    return lead.slice(0, (lead[0]?.length ?? 0) >= 16 ? 1 : 2).join(" · ")
  }
  const pos = text.toLowerCase().indexOf(term)
  const start = Math.max(0, pos - 8)
  return (
    (start ? "…" : "") +
    (text
      .slice(start, start + 180)
      .replace(/\s+/g, " ")
      .trim() || "空白笔记")
  )
}

function TaskGroup({ note, tasks }: { note: Note; tasks: NoteTask[] }) {
  const { open, folders } = useNotes()
  const { notebook } = useUi()
  const { refresh } = useData()
  const [busy, setBusy] = useState(false)
  async function toggle(task: NoteTask) {
    if (busy) return
    if (hasLocalDraft(note.id, note.rev)) {
      toast.error("这篇笔记有未同步的修改，请先打开它确认保存状态")
      return
    }
    const blocks = toggleTask(note.blocks, task)
    if (!blocks) {
      toast.error("待办位置有变化，请重新选择")
      await refresh()
      return
    }
    setBusy(true)
    try {
      const reply = await op("note_save", { note_id: note.id, base_rev: note.rev, blocks })
      if (!reply.ok) toast.error(reasonOf(reply))
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mb-4 overflow-hidden rounded-xl border">
      <button
        className="flex w-full items-center gap-2 bg-background px-4 py-3 text-left text-body hover:bg-muted"
        onClick={() => open(note.id)}
      >
        <FileText size={15} className="shrink-0 text-primary" />
        <span className="truncate font-medium">{note.title || "无标题笔记"}</span>
        <span className="ml-auto max-w-[40%] truncate text-meta text-muted-foreground">
          {folderLabel(folders, note.folderId)}
        </span>
        <ArrowUpRight className="shrink-0 text-muted-foreground" size={14} />
      </button>
      {tasks.map((t) => (
        <div className="flex items-start gap-2 border-t px-3 py-2.5" key={t.path.join(".")}>
          <button
            role="checkbox"
            aria-checked={t.checked}
            aria-label={t.text || "无标题待办"}
            disabled={busy}
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-primary disabled:opacity-50"
            onClick={() => void toggle(t)}
          >
            {t.checked ? (
              <Check className="size-[17px] rounded-full bg-primary p-0.5 text-primary-foreground" />
            ) : (
              <Circle size={17} />
            )}
          </button>
          <button
            className={cn(
              "min-w-0 flex-1 break-words text-left text-body leading-7 hover:text-primary",
              t.checked && "text-muted-foreground line-through",
            )}
            title="定位到原文"
            onClick={() => {
              open(note.id)
              notebook.setLocation({ id: t.id, path: t.path })
            }}
          >
            {t.text || "无标题待办"}
          </button>
        </div>
      ))}
    </section>
  )
}

type Deleted = { note_id: string; title: string; folder_id: string; text: string; trashed: boolean }
function Trash({ term }: { term: string }) {
  const { restore, folders, notes } = useNotes()
  const [items, setItems] = useState<Deleted[]>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError("")
    getJson<{ notes: Deleted[] }>("/api/notes", controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setItems(result.notes.filter((n) => n.trashed))
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("无法读取回收站")
      })
    return () => controller.abort()
  }, [retry, notes])
  if (error)
    return (
      <p role="alert">
        {error}{" "}
        <button onClick={() => setRetry((x) => x + 1)} className="text-primary">
          重试
        </button>
      </p>
    )
  if (!items) return <p className="py-6 text-meta text-muted-foreground">正在读取回收站…</p>
  const filtered = items.filter((n) => !term || (n.title + "\n" + n.text).toLowerCase().includes(term))
  return (
    <div className="spring-enter">
      <p className="mb-5 text-meta text-muted-foreground">展开查看文字预览。恢复后会保留原来的排版、图片和链接。</p>
      {!filtered.length && (
        <div className="py-10 text-center text-list text-muted-foreground">
          <Trash2 size={24} className="mx-auto mb-3" />
          {term ? "没有匹配的笔记" : "回收站是空的"}
        </div>
      )}
      {filtered.map((n) => (
        <div className="flex items-start gap-4 border-b py-3" key={n.note_id}>
          <details className="min-w-0 flex-1">
            <summary className="break-words text-list font-medium">
              {n.title || "无标题笔记"}
              <span className="ml-2 text-meta font-normal text-muted-foreground">
                {folderLabel(folders, n.folder_id || null)}
              </span>
            </summary>
            <p className="mt-2 max-h-64 overflow-y-auto rounded-lg bg-background p-3 text-list whitespace-pre-wrap break-words">
              {n.text || "没有可预览的文字"}
            </p>
          </details>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                if (await restore(n.note_id)) setItems((list) => list?.filter((x) => x.note_id !== n.note_id))
              } finally {
                setBusy(false)
              }
            }}
          >
            <RotateCcw />
            恢复
          </Button>
        </div>
      ))}
    </div>
  )
}
