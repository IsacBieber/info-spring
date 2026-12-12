import { useState } from "react"
import { BookOpenText, ChevronDown, Quote } from "lucide-react"
import type { Proposal, RecordItem } from "@/data/types"
import { getJson } from "@/lib/api"
import { useData } from "@/state/data"
import { citationSpans } from "@/lib/citationSpans"

type Original = { source_id: string; kind: string; locator: string; text: string }

export function RecordContext({ record }: { record: RecordItem }) {
  return <div className="space-y-2 [overflow-wrap:anywhere]">
    <div className="font-semibold">{record.title}</div>
    {record.purpose && <p className="text-muted-foreground">{record.purpose}</p>}
    {record.keyPoints.length > 0 && <ul className="list-disc space-y-1 pl-5">
      {record.keyPoints.map(k => <li key={k.id}>{k.text}</li>)}
    </ul>}
    {record.detail && <details className="text-list"><summary className="cursor-pointer text-primary">展开正文</summary>
      <p className="mt-2 whitespace-pre-wrap">{record.detail}</p></details>}
  </div>
}

function Excerpt({ source, quote }: { source: Original; quote: string }) {
  const hit = citationSpans(source.text, [{ key: source.source_id, quote }])[0]
  const [full, setFull] = useState(false)
  const { text } = source
  const from = hit && !full ? Math.max(0, hit.start - 130) : 0
  const to = hit && !full ? Math.min(text.length, hit.end + 130) : text.length
  return <div className="mt-2 border-t pt-2">
    <div className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
      {[source.kind, source.locator].filter(Boolean).join(" · ")}
      {hit && (full || from > 0 || to < text.length) && <button className="ml-auto text-primary" onClick={() => setFull(!full)}>{full ? "只看上下文" : "展开全文"}</button>}
    </div>
    {!hit && <p className="text-warning">没有在这份原文中定位到该引句，请核对。</p>}
    <p className="max-h-72 overflow-auto whitespace-pre-wrap leading-relaxed">
      {hit ? <>{from > 0 && "…"}{text.slice(from, hit.start)}<mark className="bg-quote text-inherit">{text.slice(hit.start, hit.end)}</mark>{text.slice(hit.end, to)}{to < text.length && "…"}</> : text}
    </p>
  </div>
}

export function Evidence({ p }: { p: Proposal }) {
  const { d } = useData()
  const record = d.byId[p.target]
  const [sources, setSources] = useState<Original[]>()
  const [opened, setOpened] = useState(false)
  const [error, setError] = useState(false)
  const toggle = async () => {
    setOpened(!opened)
    if (opened || sources) return
    setError(false)
    try {
      const data = await getJson<{sources: Original[]}>("/api/sources?id=" + encodeURIComponent(p.target))
      setSources(data.sources)
    } catch { setError(true) }
  }
  return <div className="space-y-5 text-[15px] [overflow-wrap:anywhere]">
    {p.reason && <section><h3 className="mb-1.5 text-list font-semibold">建议理由</h3>
      <p className="whitespace-pre-wrap leading-relaxed">{p.reason}</p>
    </section>}
    <section>
      <div className="mb-2 flex items-center gap-2">
        <Quote size={15} className="text-primary" /><h3 className="text-list font-semibold">引用依据</h3>
        {p.cites.length > 0 && <button aria-expanded={opened} onClick={() => void toggle()} className="ml-auto text-meta text-primary hover:underline">
          {opened ? "收起原文" : "核对原文"}</button>}
      </div>
      {p.cites.length === 0 && <p className="text-list text-muted-foreground">这条建议未附引文。</p>}
      {p.cites.map(({source_id, quote}, i) => {
        const source = sources?.find(s => s.source_id === source_id)
        return <blockquote key={i} className="mt-2 rounded-r-lg border-l-[3px] border-primary/45 bg-accent/50 px-4 py-3">
          <span className="mr-2 font-mono text-meta text-primary">{source_id}</span>
          <span className="whitespace-pre-wrap">{quote}</span>
          {opened && (source ? <Excerpt source={source} quote={quote} /> :
            <p className="mt-1 text-meta text-muted-foreground">{error ? "原文读取失败，请收起后重试。" : sources ? "当前记录的原文列表中没有这份来源。" : "正在读取…"}</p>)}
        </blockquote>
      })}
    </section>
    {record && !p.choice && <details className="group border-t pt-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-list font-medium"><BookOpenText size={16} />查看当前记录
        <ChevronDown className="ml-auto size-4 group-open:rotate-180" />
      </summary>
      <div className="mt-3"><RecordContext record={record} /></div>
    </details>}
  </div>
}
