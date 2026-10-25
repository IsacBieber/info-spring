import { useEffect, useState, type ReactNode } from "react"
import {
  ALargeSmall, Bold, ChevronDown, Highlighter, Italic, List, ListChecks, ListOrdered, Redo2, Strikethrough, Type, Underline, Undo2,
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

export function Toolbar({ editor }: { editor: Ed }) {
  const [, force] = useState(0)
  useEffect(() => editor.onSelectionChange(() => force((x) => x + 1)), [editor])

  let block: ReturnType<Ed["getTextCursorPosition"]>["block"] | undefined
  try {
    block = editor.getTextCursorPosition().block
  } catch {
    block = undefined
  }
  const styles = editor.getActiveStyles() as Record<string, string | boolean | undefined>
  const headingProps = block?.type === "heading" ? (block.props as { level: number; isToggleable?: boolean }) : undefined
  const level = headingProps?.level ?? 0
  const current = BLOCK_TYPES.find((t) => t.level === level) ?? BLOCK_TYPES[0]

  const setType = (t: (typeof BLOCK_TYPES)[number]) => {
    if (!block) return
    editor.updateBlock(block, t.type === "heading" ? { type: "heading", props: { level: t.level } } : { type: "paragraph" })
    editor.focus()
  }
  const setListType = (type: "bulletListItem" | "numberedListItem" | "checkListItem") => {
    if (!block) return
    editor.updateBlock(block, { type: block.type === type ? "paragraph" : type })
    editor.focus()
  }
  const toggle = (style: "bold" | "italic" | "underline" | "strike") => {
    editor.toggleStyles({ [style]: true })
    editor.focus()
  }
  const toggleCollapsible = () => {
    if (!block || !headingProps) return
    editor.updateBlock(block, { props: { isToggleable: !headingProps.isToggleable } })
    editor.focus()
  }
  // 字号、字体作用于选中的文字；选“默认”即清除
  const setStyle = (key: "fontSize" | "fontFamily", value: string) => {
    const active = styles[key]
    if (typeof active === "string") editor.removeStyles({ [key]: active })
    if (value) editor.addStyles({ [key]: value })
    editor.focus()
  }
  const highlight = (color: string | null) => {
    const active = styles.backgroundColor
    if (typeof active === "string") editor.removeStyles({ backgroundColor: active })
    if (color) editor.addStyles({ backgroundColor: color })
    editor.focus()
  }

  return (
    <div className="flex items-center gap-0.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="w-[5.5rem] justify-between px-2 font-normal" onMouseDown={(e) => e.preventDefault()}>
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
            标题可折叠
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
          <DropdownMenuItem onClick={() => setStyle("fontSize", "")}>默认</DropdownMenuItem>
          {FONT_SIZES.map((size) => (
            <DropdownMenuItem key={size} onClick={() => setStyle("fontSize", size)} className={cn(styles.fontSize === size && "bg-accent")}>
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
            <DropdownMenuItem key={f.label} onClick={() => setStyle("fontFamily", f.value)} className={cn((styles.fontFamily ?? "") === f.value && "bg-accent")}>
              <span style={{ fontFamily: f.value || undefined }}>{f.label}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <IconButton label="加粗" active={!!styles.bold} onClick={() => toggle("bold")}><Bold className="size-4" /></IconButton>
      <IconButton label="斜体" active={!!styles.italic} onClick={() => toggle("italic")}><Italic className="size-4" /></IconButton>
      <IconButton label="下划线" active={!!styles.underline} onClick={() => toggle("underline")}><Underline className="size-4" /></IconButton>
      <IconButton label="删除线" active={!!styles.strike} onClick={() => toggle("strike")}><Strikethrough className="size-4" /></IconButton>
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
              <button key={h.name} className="size-6 rounded-md border" style={{ background: `var(--hl-${h.name})` }} aria-label={`${h.label}色高亮`} title={`${h.label}色`} onMouseDown={(e) => e.preventDefault()} onClick={() => highlight(h.name)} />
            ))}
          </div>
          <DropdownMenuItem onClick={() => highlight(null)}>清除高亮</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <IconButton label="项目列表" active={block?.type === "bulletListItem"} onClick={() => setListType("bulletListItem")}><List className="size-4" /></IconButton>
      <IconButton label="编号列表" active={block?.type === "numberedListItem"} onClick={() => setListType("numberedListItem")}><ListOrdered className="size-4" /></IconButton>
      <IconButton label="待办" active={block?.type === "checkListItem"} onClick={() => setListType("checkListItem")}><ListChecks className="size-4" /></IconButton>
      <IconButton label="撤销" onClick={() => editor.undo()}><Undo2 className="size-4" /></IconButton>
      <IconButton label="重做" onClick={() => editor.redo()}><Redo2 className="size-4" /></IconButton>
    </div>
  )
}
