import { useEffect, useRef, useState, type ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Section } from "@/components/Section"
import { TRUST_LABEL, TrustDot } from "@/components/TrustDot"
import { HISTORY, type RecordItem } from "@/data/sample"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { ExpandButton } from "@/components/PaneButtons"

export function Reader() {
  const { d } = useData()
  const { currentRecord: id, openRecord: open } = useUi()
  const r = d.byId[id]
  const top = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState("content")
  const [cite, setCite] = useState<string | null>(null)

  // 换一条记录时回到内容页并滚到顶部
  useEffect(() => {
    setTab("content")
    setCite(null)
    top.current?.scrollIntoView({ block: "start" })
  }, [id])

  useEffect(() => {
    if (tab === "original" && cite) document.getElementById("cite-" + cite)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }, [tab, cite])

  const root = d.rootOf(id)
  const path = d.byId[root]?.root ? d.readingPath(root) : [id]
  const pos = path.indexOf(id)
  const rel = d.relationsOf(id)
  const relCount = rel.supportedBy.length + rel.supports.length + rel.contradicts.length + rel.replaces.length + rel.replacedBy.length

  return (
    <div ref={top}>
      <div className="sticky top-0 z-10 flex min-h-12 flex-wrap items-center gap-2 border-b bg-background/90 px-4 py-1.5 backdrop-blur md:h-12 md:flex-nowrap md:px-8">
        <ExpandButton />
        <div className="min-w-0 flex-1 truncate text-meta text-muted-foreground">
          {d.ancestors(id).map((a) => a.title).join(" / ")}
        </div>
        {pos >= 0 && (
          <div className="flex items-center gap-2">
            <span className="font-mono text-meta text-muted-foreground tabular-nums">第 {pos + 1} / {path.length} 篇</span>
            <Button variant="outline" size="sm" disabled={pos <= 0} onClick={() => open(path[pos - 1])}>上一篇</Button>
            <Button size="sm" disabled={pos >= path.length - 1} onClick={() => open(path[pos + 1])}>下一篇</Button>
          </div>
        )}
      </div>

      <div className="mx-auto grid max-w-[1120px] gap-6 px-4 pt-8 pb-20 md:px-8 xl:grid-cols-[minmax(0,1fr)_220px]">
        <article className="min-w-0 max-w-[760px]">
        {r.supersededBy && (
          <Notice>
            这是旧记录，已被新记录取代，新窗口不会读到它。{" "}
            <button className="font-medium underline underline-offset-4" onClick={() => open(r.supersededBy!)}>
              去看“{d.byId[r.supersededBy].title}”
            </button>
          </Notice>
        )}
        {!r.root && !r.parent && <Notice>这条记录没有挂在任何树上，新窗口按阅读路径读不到它。</Notice>}

        <Tabs value={tab} onValueChange={setTab}>
          <section className="overflow-hidden rounded-lg border bg-card">
            <div className="px-5 pt-5 pb-4">
              <h1 className="text-title font-semibold leading-snug">{r.title}</h1>
              <p className="mt-1.5 text-muted-foreground">{r.purpose}</p>
              <div className="mt-3 xl:hidden"><Facts r={r} inline /></div>
            </div>
            <div className="border-t px-3 py-2">
              <TabsList>
                <TabsTrigger value="content">内容</TabsTrigger>
                <TabsTrigger value="original">原始记录</TabsTrigger>
                <TabsTrigger value="relations">关联{relCount > 0 && <span className="ml-1 rounded-full bg-muted px-1.5 text-badge leading-[16px] text-muted-foreground tabular-nums">{relCount}</span>}</TabsTrigger>
                <TabsTrigger value="history">历史</TabsTrigger>
              </TabsList>
            </div>
          </section>

          <TabsContent value="content" className="mt-4 space-y-4">
            {r.root && r.state && <RootState r={r} first={path[1]} open={open} />}
            {r.keyPoints.length > 0 && (
              <Section title="关键结论">
                <ul className="divide-y">
                  {r.keyPoints.map((k, i) => (
                    <li key={i} className="flex items-baseline gap-3 px-4 py-2.5">
                      <span className="mt-2 size-1.5 shrink-0 rounded-sm bg-primary" />
                      <span className="flex-1">{k.text}</span>
                      {k.cite && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-meta text-muted-foreground" onClick={() => { setCite(k.cite!); setTab("original") }}>
                          出处
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {r.detail && (
              <Section title="详细内容" bodyClassName="px-4 py-3">
                <p>{r.detail}</p>
              </Section>
            )}
          </TabsContent>

          <TabsContent value="original" className="mt-4">
            <Section title="原始记录" aside="永不修改" bodyClassName="px-4 py-3">
              <Original r={r} focus={cite} />
            </Section>
          </TabsContent>

          <TabsContent value="relations" className="mt-4 space-y-4">
            {relCount === 0 && (
              <Section bodyClassName="px-4 py-3">
                <p>这条记录还没有和其他记录建立关联。</p>
              </Section>
            )}
            <RelList title="支持它的记录" ids={rel.supportedBy} open={open} />
            <RelList title="它支持的记录" ids={rel.supports} open={open} />
            <RelList title="与它矛盾的记录" ids={rel.contradicts} open={open} />
            <RelList title="它取代的旧记录" ids={rel.replaces} open={open} />
            <RelList title="取代它的新记录" ids={rel.replacedBy} open={open} />
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            <Section title="历史">
              <ol className="divide-y">
                {(HISTORY[id] ?? [{ at: r.updated, what: "新建", by: "Agent" }]).map((h, i) => (
                  <li key={i} className="flex gap-4 px-4 py-3">
                    <time className="w-24 shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{h.at}</time>
                    <div>
                      <div>{h.what} · <span className="text-muted-foreground">{h.by}</span></div>
                      {h.note && <div className="text-body">{h.note}</div>}
                    </div>
                  </li>
                ))}
              </ol>
            </Section>
          </TabsContent>
        </Tabs>
        </article>
        <aside className="hidden xl:block">
          <div className="sticky top-16 rounded-lg border bg-card px-4 py-3">
            <Facts r={r} />
          </div>
        </aside>
      </div>
    </div>
  )
}

// 侧面只放最必要的三项：可信状态、是不是你的决定、更新时间
function Facts({ r, inline }: { r: RecordItem; inline?: boolean }) {
  const items: [string, ReactNode][] = []
  if (!r.root) items.push(["可信状态", <span className="inline-flex items-center gap-1.5"><TrustDot trust={r.trust} />{TRUST_LABEL[r.trust]}</span>])
  if (r.decision) items.push(["你的决定", "是"])
  items.push(["更新", <time className="tabular-nums">{r.updated}</time>])
  if (inline)
    return (
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted-foreground">
        {items.map(([k, v]) => <span key={k}>{k} <span className="text-foreground">{v}</span></span>)}
      </div>
    )
  return (
    <dl className="space-y-2.5 text-list">
      {items.map(([k, v]) => (
        <div key={k} className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Notice({ children }: { children: ReactNode }) {
  return <div className="mb-5 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-warning">{children}</div>
}

function RootState({ r, first, open }: { r: RecordItem; first?: string; open: (id: string) => void }) {
  return (
    <Section title="现状" bodyClassName="space-y-3 px-4 py-3">
      <div>
        <div className="text-meta text-muted-foreground">目标</div>
        <p>{r.state!.goal}</p>
      </div>
      <div>
        <div className="text-meta text-muted-foreground">进展</div>
        <p>{r.state!.progress}</p>
      </div>
      {first && <Button onClick={() => open(first)}>从第一篇开始读</Button>}
    </Section>
  )
}

function RelList({ title, ids, open }: { title: string; ids: string[]; open: (id: string) => void }) {
  const { d } = useData()
  if (!ids.length) return null
  return (
    <Section title={title}>
      <ul className="divide-y">
        {ids.map((x) => (
          <li key={x}>
            <button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted" onClick={() => open(x)}>
              <TrustDot trust={d.byId[x].trust} />
              <span className="flex-1">{d.byId[x].title}</span>
              <span className="text-meta text-muted-foreground">{d.ancestors(x).slice(0, -1).map((a) => a.title).join(" / ")}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

// 把原始记录里被关键结论引用的片段高亮出来
function Original({ r, focus }: { r: RecordItem; focus: string | null }) {
  if (!r.original) return <p>这条记录是在讨论中直接写下的，没有单独的原始记录。</p>
  const parts = r.original.split(/\[\[(\w+)\]\]/)
  const nodes: ReactNode[] = []
  let buf = ""
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      buf += parts[i]
      continue
    }
    const key = parts[i]
    const quote = r.cites?.[key]
    const at = quote ? buf.lastIndexOf(quote) : -1
    if (quote && at >= 0) {
      nodes.push(buf.slice(0, at))
      nodes.push(
        <mark key={key} id={"cite-" + key} className={`rounded bg-quote px-0.5 text-inherit ${focus === key ? "ring-2 ring-warning" : ""}`}>
          {quote}
        </mark>,
      )
      buf = buf.slice(at + quote.length)
    }
  }
  nodes.push(buf)
  return <div className="whitespace-pre-wrap leading-[1.85]">{nodes}</div>
}
