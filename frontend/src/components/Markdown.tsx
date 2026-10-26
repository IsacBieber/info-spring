import ReactMarkdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import { cn } from "@/lib/utils"

// 记录里的文字按 Markdown 显示（表格、列表、代码、加粗……）。不渲染原始 HTML：库里的文字只当文字。
// [[编号]] 是记录之间的链接（规则 C11），显示成那条记录的标题，点了打开它。

const RECORD_LINK = /\[\[([^\]\s]+)\]\]/g
const RECORD_HREF = "#record:"

const components: Components = {
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  h1: ({ children }) => <h3 className="mt-4 mb-2 text-heading font-semibold first:mt-0">{children}</h3>,
  h2: ({ children }) => <h4 className="mt-4 mb-2 font-semibold first:mt-0">{children}</h4>,
  h3: ({ children }) => <h5 className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</h5>,
  h4: ({ children }) => <h6 className="mt-3 mb-1.5 font-semibold first:mt-0">{children}</h6>,
  ul: ({ children, className }) => <ul className={cn("my-2 list-disc space-y-1 pl-5", className?.includes("contains-task-list") && "list-none pl-1")}>{children}</ul>,
  ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground">{children}</blockquote>,
  hr: () => <hr className="my-4 border-border" />,
  pre: ({ children }) => <pre className="my-2 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-meta leading-relaxed">{children}</pre>,
  code: ({ children, className }) =>
    className ? <code className={className}>{children}</code> : <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">{children}</code>,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-body">{children}</table>
    </div>
  ),
  th: ({ children, style }) => <th className="border bg-muted px-3 py-1.5 text-left font-semibold" style={style}>{children}</th>,
  td: ({ children, style }) => <td className="border px-3 py-1.5 align-top" style={style}>{children}</td>,
  input: ({ checked }) => <input type="checkbox" checked={checked} readOnly className="mr-1.5 align-middle" />,
}

export function Markdown({ text, inline, titleOf, onOpenRecord, className }: {
  text: string
  /** 单行（关键结论、目标）：不包段落，嵌在列表项里不多出空白 */
  inline?: boolean
  titleOf?: (id: string) => string | undefined
  onOpenRecord?: (id: string) => void
  className?: string
}) {
  const source = text.replace(RECORD_LINK, (whole, id: string) => {
    const title = titleOf?.(id)
    return title ? `[${title.replace(/[[\]]/g, "")}](${RECORD_HREF}${encodeURIComponent(id)})` : whole
  })
  return (
    <div className={cn("break-words", className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          ...components,
          ...(inline ? { p: ({ children }) => <>{children}</> } : {}),
          a: ({ href, children }) =>
            href?.startsWith(RECORD_HREF) ? (
              <button className="text-primary underline-offset-4 hover:underline" onClick={() => onOpenRecord?.(decodeURIComponent(href.slice(RECORD_HREF.length)))}>
                {children}
              </button>
            ) : (
              <a href={href} target="_blank" rel="noreferrer noopener" className="text-primary underline underline-offset-4">
                {children}
              </a>
            ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
}
