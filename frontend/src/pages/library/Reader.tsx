import { useEffect, useRef, useState, type ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { Section } from "@/components/Section"
import { TRUST_LABEL, TrustDot } from "@/components/TrustDot"
import type { HistoryEntry, RecordItem, Source } from "@/data/types"
import { getJson } from "@/lib/api"
import { citationSpans } from "@/lib/citationSpans"
import { shortTime, useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { ExpandButton } from "@/components/PaneButtons"
import { reference } from "@/lib/noteDocument"
import { matchPassage } from "@/lib/search"
import { useNotes } from "@/pages/notes/useNotes"
import { Markdown } from "@/components/Markdown"

export function Reader() {
  const { d, loaded } = useData()
  const { currentRecord: id, openRecord: open } = useUi()
  const r = d.byId[id]
  let first: string | undefined
  for (const root of d.roots) {
    first = d.readingPath(root)[0]
    if (first) break
  }
  first ??= d.orphans[0]

  // 还没选记录（或选的记录不在了）：打开第一棵树的第一篇
  useEffect(() => {
    if (!r && first) open(first)
  }, [r, first, open])

  if (!r) {
    return (
      <div className="mx-auto max-w-[760px] px-4 py-10 md:px-8">
        <ExpandButton />
        <p className="mt-4 text-muted-foreground">{loaded ? "库里还没有记录。在 Agent 的对话里讨论出结论后，让它存进 Info Spring，就会出现在这里。" : "正在读取……"}</p>
      </div>
    )
  }
  return <RecordReader r={r} />
}

function RecordReader({ r }: { r: RecordItem }) {
  const { d, noteLinks } = useData()
  const { notes, open: openNote } = useNotes()
  const { openRecord, focus, setFocus, go, recordHit, setRecordHit } = useUi()
  const backlinks = noteLinks.incoming.get(reference({ kind: "record", id: r.id })) ?? []
  const open = (id: string) => {
    if (focus && !d.ancestors(id).some((record) => record.id === focus)) setFocus(null)
    openRecord(id)
  }
  const titleOf = (x: string) => d.byId[x]?.title
  const id = r.id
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
    if (!recordHit || recordHit.id !== id) return
    if (tab !== "content") { setTab("content"); return }
    const frame = requestAnimationFrame(() => {
      const area = top.current
      if (!area) return
      const score = matchPassage(recordHit)
      let target: HTMLElement | undefined
      let best = 0
      if (recordHit.match !== "id" && recordHit.where !== "标题") {
        for (const el of area.querySelectorAll<HTMLElement>("section p, [role=tabpanel] :is(li,p,h1,h2,h3,h4,pre,td)")) {
          const value = score(el.textContent ?? "")
          if (value > best) { best = value; target = el }
        }
      }
      if (target) {
        target.scrollIntoView({ block: "center" })
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
          target.animate([{ backgroundColor: getComputedStyle(area).getPropertyValue("--accent") }, { backgroundColor: "transparent" }], 1700)
        }
      } else area.scrollIntoView({ block: "start" })
      setRecordHit(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [id, recordHit, setRecordHit, tab])

  useEffect(() => {
    if (tab === "original" && cite) document.getElementById("cite-" + cite)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }, [tab, cite])

  const root = d.rootOf(id)
  const path = d.byId[root]?.root ? d.readingPath(root) : [id]
  const pos = path.indexOf(id)
  const rel = d.relationsOf(id)
  const relCount = Object.values(rel).reduce((n, ids) => n + ids.length, backlinks.length)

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
        <article className="min-w-0 max-w-[760px] [overflow-wrap:anywhere]">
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
          <section className="overflow-hidden rounded-xl border bg-card shadow-xs">
            <div className="px-5 pt-6 pb-5">
              <h1 className="text-title font-semibold leading-snug">{r.title}</h1>
              <p className="mt-2 text-body text-muted-foreground">{r.purpose}</p>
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
                    <li key={i} className="flex items-baseline gap-3 px-5 py-3">
                      <span className="mt-2 size-1.5 shrink-0 rounded-sm bg-primary" />
                      <Markdown text={k.text} inline className="min-w-0 flex-1 text-[17px] leading-[1.85]" titleOf={titleOf} onOpenRecord={open} />
                      {k.cite && (
                        <Button variant="ghost" size="sm" className="h-7 px-2 text-meta text-muted-foreground" onClick={() => { setCite(k.id); setTab("original") }}>
                          出处
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {r.detail && (
              <Section title="详细内容" bodyClassName="px-5 py-4 text-[17px] leading-[1.85]">
                <Markdown text={r.detail} titleOf={titleOf} onOpenRecord={open} />
              </Section>
            )}
          </TabsContent>

          <TabsContent value="original" className="mt-4">
            <Section title="原始记录" aside="永不修改" bodyClassName="px-4 py-3">
              {tab === "original" && <Original r={r} focus={cite} />}
            </Section>
          </TabsContent>

          <TabsContent value="relations" className="mt-4 space-y-4">
            {relCount === 0 && (
              <Section bodyClassName="px-4 py-3">
                <p>这条记录还没有和其他记录建立关联。</p>
              </Section>
            )}
            {backlinks.length > 0 && <Section title="引用这条记录的笔记">
              {backlinks.map(noteId => <button key={noteId} className="block w-full px-4 py-2 text-left text-list text-primary hover:bg-muted"
                onClick={() => { openNote(noteId); go("notes") }}>{notes.find(n => n.id === noteId)?.title || "无标题笔记"}</button>)}
            </Section>}
            <RelList title="支持它的记录" ids={rel.supportedBy} open={open} />
            <RelList title="它支持的记录" ids={rel.supports} open={open} />
            <RelList title="与它矛盾的记录" ids={rel.contradicts} open={open} />
            <RelList title="它取代的旧记录" ids={rel.replaces} open={open} />
            <RelList title="取代它的新记录" ids={rel.replacedBy} open={open} />
            <RelList title="它引用的记录" ids={rel.cites} open={open} />
            <RelList title="引用它的记录" ids={rel.citedBy} open={open} />
            <RelList title="相关的记录" ids={rel.related} open={open} />
          </TabsContent>

          <TabsContent value="history" className="mt-4">
            {tab === "history" && <History id={id} />}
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
  const { d } = useData()
  const titleOf = (x: string) => d.byId[x]?.title
  return (
    <Section title="现状" bodyClassName="space-y-3 px-4 py-3">
      <div>
        <div className="text-meta text-muted-foreground">目标</div>
        <Markdown text={r.state!.goal} titleOf={titleOf} onOpenRecord={open} />
      </div>
      <div>
        <div className="text-meta text-muted-foreground">进展</div>
        <Markdown text={r.state!.progress} titleOf={titleOf} onOpenRecord={open} />
      </div>
      {first && <Button onClick={() => open(first)}>从第一篇开始读</Button>}
    </Section>
  )
}

function RelList({ title, ids, open }: { title: string; ids: string[]; open: (id: string) => void }) {
  const { d } = useData()
  ids = ids.filter((x) => d.byId[x])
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

// 这条记录的历史：从服务取（谁在什么时候做了什么）
function History({ id }: { id: string }) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null)
  const { records } = useData()
  useEffect(() => {
    let live = true
    getJson<{ entries: { at: string; what: string; by: string; note: string | null }[] }>(`/api/history?id=${encodeURIComponent(id)}`)
      .then((res) => live && setEntries(res.entries.map((e) => ({ at: shortTime(e.at), what: e.what, by: e.by, note: e.note ?? undefined }))))
      .catch(() => live && setEntries([]))
    return () => {
      live = false
    }
  }, [id, records])
  return (
    <Section title="历史">
      {entries === null ? (
        <p className="px-4 py-3 text-muted-foreground">正在读取……</p>
      ) : (
        <ol className="divide-y">
          {entries.map((h, i) => (
            <li key={i} className="flex gap-4 px-4 py-3">
              <time className="w-24 shrink-0 font-mono text-meta text-muted-foreground tabular-nums">{h.at}</time>
              <div>
                <div>{h.what} · <span className="text-muted-foreground">{h.by}</span></div>
                {h.note && <div className="text-body">{h.note}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  )
}

// 原始记录：这条记录引用的原文全文，被关键结论引用的片段高亮
function Original({ r, focus }: { r: RecordItem; focus: string | null }) {
  const [sources, setSources] = useState<Source[] | null>(null)
  const sourceIds = [...new Set(r.keyPoints.flatMap((point) => point.cite ? [point.cite.sourceId] : []))].join("\0")
  useEffect(() => {
    let live = true
    setSources(null)
    getJson<{ sources: { source_id: string; kind: string; locator: string; text: string }[] }>(`/api/sources?id=${encodeURIComponent(r.id)}`)
      .then((res) => live && setSources(res.sources.map((x) => ({ id: x.source_id, kind: x.kind, locator: x.locator, text: x.text }))))
      .catch(() => live && setSources([]))
    return () => {
      live = false
    }
  }, [r.id, sourceIds])
  if (sources === null) return <p className="text-muted-foreground">正在读取……</p>
  if (sources.length === 0) return <p>这条记录是在讨论中直接写下的，没有单独的原始记录。</p>
  return (
    <div className="space-y-5">
      {sources.map((source) => (
        <div key={source.id}>
          {sources.length > 1 || source.locator ? <div className="mb-1 text-meta text-muted-foreground">{[source.kind, source.locator].filter(Boolean).join(" · ")}</div> : null}
          <Highlighted text={source.text} cites={r.keyPoints.flatMap((k) => (k.cite && k.cite.sourceId === source.id ? [{ key: k.id, quote: k.cite.quote }] : []))} focus={focus} />
        </div>
      ))}
    </div>
  )
}

function Highlighted({ text, cites, focus }: { text: string; cites: { key: string; quote: string }[]; focus: string | null }) {
  // 找出每段引文在原文里的位置，按位置排好、去掉重叠的，再切开
  const spans = citationSpans(text, cites)
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const c of spans) {
    if (c.start < cursor) continue
    nodes.push(text.slice(cursor, c.start))
    nodes.push(
      <mark key={c.key} id={"cite-" + c.key} className={`rounded bg-quote px-0.5 text-inherit ${focus === c.key ? "ring-2 ring-warning" : ""}`}>
        {text.slice(c.start, c.end)}
      </mark>,
    )
    cursor = c.end
  }
  nodes.push(text.slice(cursor))
  useEffect(() => {
    if (focus) document.getElementById("cite-" + focus)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }, [focus])
  return <div className="whitespace-pre-wrap leading-[1.85]">{nodes}</div>
}
