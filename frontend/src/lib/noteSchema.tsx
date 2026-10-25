import { BlockNoteSchema, defaultStyleSpecs } from "@blocknote/core"
import { createReactStyleSpec } from "@blocknote/react"

// 笔记编辑器的扩展样式：任意字号与字体。仍可派生成纯文字给 Agent 读取。
const FontSize = createReactStyleSpec(
  { type: "fontSize", propSchema: "string" },
  { render: ({ value, contentRef }) => <span style={{ fontSize: value }} ref={contentRef} /> },
)

const FontFamily = createReactStyleSpec(
  { type: "fontFamily", propSchema: "string" },
  { render: ({ value, contentRef }) => <span style={{ fontFamily: value }} ref={contentRef} /> },
)

export const noteSchema = BlockNoteSchema.create({
  styleSpecs: { ...defaultStyleSpecs, fontSize: FontSize, fontFamily: FontFamily },
})

export const FONT_SIZES = ["12px", "14px", "16px", "18px", "20px", "24px", "28px", "32px", "40px"]

export const FONTS = [
  { label: "默认", value: "" },
  { label: "宋体", value: '"Noto Serif SC", "Songti SC", SimSun, serif' },
  { label: "楷体", value: '"LXGW WenKai", KaiTi, STKaiti, serif' },
  { label: "等宽", value: '"JetBrains Mono", Consolas, monospace' },
]
