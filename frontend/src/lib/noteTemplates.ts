import type { NoteDraft } from "./noteSave"

const heading = (content: string) => ({ type: "heading", props: { level: 2 }, content })
const line = (content = "") => ({ type: "paragraph", content })
const task = (content = "") => ({ type: "checkListItem", props: { checked: false }, content })

export const templates: NoteDraft[] = [
  {
    title: "会议纪要",
    blocks: [line("参会人 "), heading("议题"), line(), heading("讨论与决定"), line(), heading("行动项"), task()],
  },
  {
    title: "实验记录",
    blocks: [
      heading("问题与假设"),
      line(),
      heading("环境与方法"),
      line("版本与参数 "),
      line("对照组 "),
      heading("结果与证据"),
      line(),
      heading("结论与局限"),
      line(),
      heading("下一步"),
      task(),
    ],
  },
  {
    title: "每周复盘",
    blocks: [
      heading("本周完成"),
      line(),
      heading("遇到的问题"),
      line(),
      heading("可以改进的地方"),
      line(),
      heading("下周计划"),
      task(),
    ],
  },
  {
    title: "阅读笔记",
    blocks: [
      line("作者与出处 "),
      heading("核心观点"),
      line(),
      heading("摘录"),
      { type: "quote", content: "" },
      heading("我的理解"),
      line(),
      heading("待验证"),
      task(),
    ],
  },
]

// 新笔记独立分配块 ID，不改动来源。内嵌链接、图片和文字格式按原样复制。
export function copyBlocks(blocks: unknown[], resetTasks: boolean): unknown[] {
  return blocks.map((raw) => {
    const block = raw as { type: string; content?: unknown; children?: unknown[]; props?: Record<string, unknown> }
    return {
      ...block,
      id: crypto.randomUUID(),
      // 编辑器接受字符串简写，服务的纯文本导出只读取行内节点数组。
      ...(typeof block.content === "string"
        ? { content: block.content ? [{ type: "text", text: block.content, styles: {} }] : [] }
        : {}),
      ...(resetTasks && block.type === "checkListItem" ? { props: { ...block.props, checked: false } } : {}),
      ...(block.children ? { children: copyBlocks(block.children, resetTasks) } : {}),
    }
  })
}

// 导出的 Markdown 用一行一级标题作为篇名。导回时不要重复插入正文。
export function splitImport(filename: string, text: string) {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  const markdown = /\.(md|markdown)$/i.test(filename)
  const first = markdown ? /^#[ \t]+([^\n]+)(?:\n+|$)/.exec(source) : null
  return {
    title: first?.[1]?.trim() || filename.replace(/\.(md|markdown|txt)$/i, ""),
    body: first ? source.slice(first[0].length) : source,
    markdown,
  }
}
