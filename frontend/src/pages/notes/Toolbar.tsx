import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ALargeSmall, Baseline, Bold, ChevronDown, ChevronLeft, ChevronRight, Code2, Highlighter, Italic, List, ListChecks, ListOrdered, Quote, Redo2, RemoveFormatting, Strikethrough, Type, Underline, Undo2,
} from "lucide-react"
import type { BlockNoteEditor } from "@blocknote/core"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { FONTS, FONT_SIZES } from "@/lib/noteSchema"
import { cn } from "@/lib/utils"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Ed = BlockNoteEditor<any, any, any>

export function IconButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: ReactNode }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className={cn("size-8 shrink-0 text-muted-foreground hover:text-foreground", active && "bg-accent text-foreground")}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

const BLOCK_TYPES = [
  { label: "正文", type: "paragraph" as const, level: 0, size: "" },
  { label: "标题 1", type: "heading" as const, level: 1, size: "text-title" },
  { label: "标题 2", type: "heading" as const, level: 2, size: "text-heading" },
  { label: "标题 3", type: "heading" as const, level: 3, size: "text-body" },
  { label: "标题 4", type: "heading" as const, level: 4, size: "text-body" },
  { label: "标题 5", type: "heading" as const, level: 5, size: "text-list" },
  { label: "标题 6", type: "heading" as const, level: 6, size: "text-meta" },
]
const HIGHLIGHTS = [
  { name: "yellow", label: "黄" },
  { name: "green", label: "绿" },
  { name: "blue", label: "蓝" },
  { name: "pink", label: "粉" },
  { name: "purple", label: "紫" },
]

const TEXT_COLORS = [
  { name: "gray", label: "灰", css: "#6b6a66" },
  { name: "red", label: "红", css: "#b3402f" },
  { name: "orange", label: "橙", css: "#b85d31" },
  { name: "green", label: "绿", css: "#3f7a52" },
  { name: "blue", label: "蓝", css: "#31579a" },
  { name: "purple", label: "紫", css: "#6b4c9a" },
]
const CLEARABLE_STYLES = ["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor", "fontSize", "fontFamily"] as const

type StyleKey = "bold" | "italic" | "underline" | "strike" | "fontSize" | "fontFamily" | "backgroundColor" | "textColor"

// 保留整排工具的键盘与触控滚动，只有内容被遮住时才显示翻页按钮。
function FormatStrip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [start, setStart] = useState(true)
  const [end, setEnd] = useState(false)
  useEffect(() => {
    const el = ref.current!
    const check = () => {
      setOverflow(el.firstElementChild!.scrollWidth > el.parentElement!.clientWidth + 1)
      setStart(el.scrollLeft < 1)
      setEnd(el.scrollLeft + el.clientWidth >= el.scrollWidth - 1)
    }
    const observer = new ResizeObserver(check)
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    observer.observe(el.parentElement!)
    el.addEventListener("scroll", check)
    return () => { observer.disconnect(); el.removeEventListener("scroll", check) }
  }, [])
  const move = (direction: number) => {
    const el = ref.current!
    el.scrollBy({ left: direction * Math.max(90, el.clientWidth - 64) })
  }
  const arrow = "grid h-8 w-6 shrink-0 place-items-center rounded text-primary hover:bg-accent disabled:text-muted-foreground/40"
  return <div className="flex min-w-0 flex-1 items-center">
    {overflow && <button aria-label="前一组格式" disabled={start} className={arrow} onMouseDown={e => e.preventDefault()} onClick={() => move(-1)}><ChevronLeft size={16}/></button>}
    <div ref={ref} className="note-formatting min-w-0 flex-1 overflow-x-auto" role="group" aria-label="文字格式">
      <div className="flex w-max items-center gap-0.5">{children}</div>
    </div>
    {overflow && <button aria-label="后一组格式" disabled={end} className={arrow} onMouseDown={e => e.preventDefault()} onClick={() => move(1)}><ChevronRight size={16}/></button>}
  </div>
}

export function Toolbar({ editor, size }: { editor: Ed; size: number }) {
  const [, force] = useState(0)
  // 只在块类型或格式变化时刷新整排按钮。普通打字只移动光标。
  useEffect(() => {
    const signature = () => {
      const { selection, storedMarks } = editor.prosemirrorState
      const parent = selection.$from.parent
      return JSON.stringify([parent.type.name, parent.attrs, (storedMarks ?? selection.$from.marks()).map(m => m.toJSON())])
    }
    let last = signature()
    const update = () => {
      const next = signature()
      if (last !== next) {
        last = next
        force(x => x + 1)
      }
    }
    const off = editor.onSelectionChange(update)
    const changed = editor.onChange(update)
    return () => { off?.(); changed?.() }
  }, [editor])

  let block: ReturnType<Ed["getTextCursorPosition"]>["block"] | undefined
  try {
    block = editor.getTextCursorPosition().block
  } catch {
    block = undefined
  }
  // 光标在空段落、还没打字时，样式是“待用”的（stored marks），不在选区上。
  // 按钮状态要把这份待用样式算进去，点完立刻就能看到亮起。
  const styles = { ...(editor.getActiveStyles() as Record<string, string | boolean | undefined>) }
  let stored: readonly import("@tiptap/pm/model").Mark[] | null = null
  try {
    stored = editor.prosemirrorState.storedMarks ?? null
  } catch {
    stored = null
  }
  if (stored) {
    for (const mark of stored) styles[mark.type.name] = (mark.attrs as { stringValue?: string }).stringValue ?? true
  }
  const headingProps = block?.type === "heading" ? (block.props as { level: number; isToggleable?: boolean }) : undefined
  const level = headingProps?.level ?? 0
  const current = BLOCK_TYPES.find((t) => t.level === level) ?? BLOCK_TYPES[0]

  const setType = (t: (typeof BLOCK_TYPES)[number]) => {
    if (!block) return
    editor.updateBlock(block, t.type === "heading" ? { type: "heading", props: { level: t.level } } : { type: "paragraph" })
    editor.focus()
  }
  const setListType = (type: "bulletListItem" | "numberedListItem" | "checkListItem" | "quote" | "codeBlock") => {
    if (!block) return
    editor.updateBlock(block, { type: block.type === type ? "paragraph" : type })
    editor.focus()
  }
  const clearFormats = () => {
    try {
      const schemaMarks = editor.prosemirrorState.schema.marks
      if (!editor.prosemirrorState.selection.empty) {
        editor.transact((tr) => {
          for (const key of CLEARABLE_STYLES) {
            const mark = schemaMarks[key]
            if (mark) tr.removeMark(tr.selection.from, tr.selection.to, mark)
          }
        })
      } else {
        const drop = new Set<string>(CLEARABLE_STYLES)
        const base = (editor.prosemirrorState.storedMarks ?? []).filter((m) => !drop.has(m.type.name))
        editor.transact((tr) => {
          tr.setStoredMarks(base)
          tr.setMeta("addToHistory", false)
        })
      }
      editor.focus()
    } catch {
      // 忽略当前选区不支持的标记清理
    }
    force((x) => x + 1)
  }
  // 样式应用：有选中文字就作用在选区上；光标在空段落就先记成“待用样式”（stored marks），下一个字生效。
  const applyStyle = (key: StyleKey, next: string | boolean | null) => {
    const current = styles[key]
    // 再点一次已经生效的加粗/斜体等 = 关掉
    const desired = next === true && current === true ? null : next === "" ? null : next
    try {
      if (!editor.prosemirrorState.selection.empty) {
        // 先把选区里同类样式整体清掉（不管旧值是什么），再按需要加新值：
        // 这样“选默认/清除”一定生效，混合选区也会被统一成同一个值。
        const type = editor.prosemirrorState.schema.marks[key]
        if (type) {
          editor.transact((tr) => {
            tr.removeMark(tr.selection.from, tr.selection.to, type)
          })
        } else if (typeof current === "string" || typeof current === "boolean") {
          editor.removeStyles({ [key]: current } as never)
        }
        if (desired !== null) editor.addStyles({ [key]: desired } as never)
        editor.focus()
      } else {
        const base = (editor.prosemirrorState.storedMarks ?? []).filter((mark) => mark.type.name !== key)
        if (desired !== null) {
          const type = editor.prosemirrorState.schema.marks[key]
          if (type) base.push(desired === true ? type.create() : type.create({ stringValue: desired }))
        }
        editor.transact((tr) => {
          tr.setStoredMarks(base)
          tr.setMeta("addToHistory", false)
        })
        editor.focus()
      }
    } catch {
      // 万一这个版本没有底层接口：退回原来的选区样式，至少选中文字时可用
      if (desired !== null) editor.addStyles({ [key]: desired } as never)
      editor.focus()
    }
    force((x) => x + 1)
  }
  const toggleCollapsible = () => {
    if (!block || !headingProps) return
    editor.updateBlock(block, { props: { isToggleable: !headingProps.isToggleable } })
    editor.focus()
  }

  return (
    <FormatStrip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="w-[5rem] justify-between px-2 font-normal" onMouseDown={(e) => e.preventDefault()}>
            {current.label}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {BLOCK_TYPES.map((t) => (
            <DropdownMenuItem key={t.label} onClick={() => setType(t)}>
              <span className={cn(t.size, t.level > 0 && "font-semibold")}>{t.label}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked={!!headingProps?.isToggleable} disabled={!headingProps} onCheckedChange={toggleCollapsible}>
            折叠嵌套内容
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn("size-8 text-muted-foreground hover:text-foreground", styles.fontSize && "bg-accent text-foreground")} aria-label="字号" title="字号" onMouseDown={(e) => e.preventDefault()}>
            <ALargeSmall className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-28">
          <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">字号</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => applyStyle("fontSize", null)}>默认（{size}）</DropdownMenuItem>
          {FONT_SIZES.map((size) => (
            <DropdownMenuItem key={size} onClick={() => applyStyle("fontSize", size)} className={cn(styles.fontSize === size && "bg-accent")}>
              <span className="tabular-nums">{parseInt(size)}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn("size-8 text-muted-foreground hover:text-foreground", styles.fontFamily && "bg-accent text-foreground")} aria-label="字体" title="字体" onMouseDown={(e) => e.preventDefault()}>
            <Type className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">字体</DropdownMenuLabel>
          {FONTS.map((f) => (
            <DropdownMenuItem key={f.label} onClick={() => applyStyle("fontFamily", f.value || null)} className={cn((styles.fontFamily ?? "") === f.value && "bg-accent")}>
              <span style={{ fontFamily: f.value || undefined }}>{f.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <IconButton label="加粗" active={!!styles.bold} onClick={() => applyStyle("bold", true)}><Bold className="size-4" /></IconButton>
      <IconButton label="斜体" active={!!styles.italic} onClick={() => applyStyle("italic", true)}><Italic className="size-4" /></IconButton>
      <IconButton label="下划线" active={!!styles.underline} onClick={() => applyStyle("underline", true)}><Underline className="size-4" /></IconButton>
      <IconButton label="删除线" active={!!styles.strike} onClick={() => applyStyle("strike", true)}><Strikethrough className="size-4" /></IconButton>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn("size-8 text-muted-foreground hover:text-foreground", styles.backgroundColor && "bg-accent text-foreground")} aria-label="高亮" title="高亮" onMouseDown={(e) => e.preventDefault()}>
            <Highlighter className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">高亮</DropdownMenuLabel>
          <div className="flex gap-1.5 px-2 pb-2">
            {HIGHLIGHTS.map((h) => (
              <button key={h.name} className="size-6 rounded-md border" style={{ background: `var(--hl-${h.name})` }} aria-label={`${h.label}色高亮`} title={`${h.label}色`} onMouseDown={(e) => e.preventDefault()} onClick={() => applyStyle("backgroundColor", h.name)} />
            ))}
          </div>
          <DropdownMenuItem onClick={() => applyStyle("backgroundColor", null)}>清除高亮</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn("size-8 text-muted-foreground hover:text-foreground", styles.textColor && "bg-accent text-foreground")} aria-label="文字颜色" title="文字颜色" onMouseDown={(e) => e.preventDefault()}>
            <Baseline className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">文字颜色</DropdownMenuLabel>
          <div className="flex gap-1.5 px-2 pb-2">
            {TEXT_COLORS.map((c) => (
              <button key={c.name} className="size-6 rounded-md border" style={{ background: c.css }} aria-label={`${c.label}色文字`} title={`${c.label}色`} onMouseDown={(e) => e.preventDefault()} onClick={() => applyStyle("textColor", c.name)} />
            ))}
          </div>
          <DropdownMenuItem onClick={() => applyStyle("textColor", null)}>恢复默认颜色</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <IconButton label="清除格式" onClick={clearFormats}><RemoveFormatting className="size-4" /></IconButton>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <IconButton label="项目列表" active={block?.type === "bulletListItem"} onClick={() => setListType("bulletListItem")}><List className="size-4" /></IconButton>
      <IconButton label="编号列表" active={block?.type === "numberedListItem"} onClick={() => setListType("numberedListItem")}><ListOrdered className="size-4" /></IconButton>
      <IconButton label="待办" active={block?.type === "checkListItem"} onClick={() => setListType("checkListItem")}><ListChecks className="size-4" /></IconButton>
      <IconButton label="引用" active={block?.type === "quote"} onClick={() => setListType("quote")}><Quote className="size-4" /></IconButton>
      <IconButton label="代码块" active={block?.type === "codeBlock"} onClick={() => setListType("codeBlock")}><Code2 className="size-4" /></IconButton>
      <span className="mx-1.5 h-4 w-px bg-border" />
      <IconButton label="撤销" onClick={() => editor.undo()}><Undo2 className="size-4" /></IconButton>
      <IconButton label="重做" onClick={() => editor.redo()}><Redo2 className="size-4" /></IconButton>
    </FormatStrip>
  )
}
