import { BlockNoteSchema, createStyleSpec, defaultStyleSpecs } from "@blocknote/core"

// 笔记编辑器的扩展样式：任意字号与字体。仍可派生成纯文字给 Agent 读取。
//
// 这里用「纯 DOM 规格」而不是 React 规格（createReactStyleSpec）：
// React 规格渲染的 <span> 会在重渲染时替换文本节点，输入法组字（中文/日文拼音）
// 过程中一重渲染就会打断组字，表现为首字丢失、或只留下拼音首字母（BlockNote #1849 同一机制）。
// 纯 DOM 规格由 ProseMirror 直接管理节点，不经过 React，不受影响。
const FontSize = createStyleSpec(
  { type: "fontSize", propSchema: "string" },
  {
    render: (value) => {
      const dom = document.createElement("span")
      dom.style.fontSize = value
      return { dom, contentDOM: dom }
    },
  },
)

const FontFamily = createStyleSpec(
  { type: "fontFamily", propSchema: "string" },
  {
    render: (value) => {
      const dom = document.createElement("span")
      dom.style.fontFamily = value
      return { dom, contentDOM: dom }
    },
  },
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
