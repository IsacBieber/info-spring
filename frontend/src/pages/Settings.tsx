import { useState } from "react"
import { toast } from "sonner"
import { Input } from "@/components/ui/input"
import { useSettings } from "@/state/settings"
import { Button } from "@/components/ui/button"
import { PageHeader, Section } from "@/components/Section"
import { ThemeSwitch } from "@/components/ThemeSwitch"

export function Settings() {
  const { libraryPath, setLibraryPath } = useSettings()
  const [draft, setDraft] = useState(libraryPath)
  const changed = draft.trim() !== libraryPath
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 md:px-8">
      <PageHeader title="设置" />
      <div className="space-y-4">
        <Section title="库" bodyClassName="divide-y">
          <div className="space-y-2 px-4 py-3">
            <label htmlFor="library-path" className="font-medium">位置</label>
            <div className="text-meta text-muted-foreground">一个库可以放任意多棵树。Windows 写成 D:\notes\spring，Linux 写成 /home/me/spring。</div>
            <div className="flex gap-2">
              <Input id="library-path" value={draft} onChange={(e) => setDraft(e.target.value)} className="font-mono" spellCheck={false} />
              <Button disabled={!changed || !draft.trim()} onClick={() => { setLibraryPath(draft.trim()); toast.success("库位置已更改，下次启动时使用新位置") }}>保存</Button>
            </div>
          </div>
          <Row label="备份" hint="上次 10-26 03:00 · 把整个库复制一份，可用来恢复">
            <Button variant="outline" size="sm" onClick={() => toast.success("已开始备份")}>立即备份</Button>
          </Row>
        </Section>
        <Section title="外观" bodyClassName="divide-y">
          <Row label="主题" hint="跟随系统、浅色或深色">
            <div className="w-36"><ThemeSwitch /></div>
          </Row>
        </Section>
      </div>
    </div>
  )
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div>
        <div className="font-medium">{label}</div>
        <div className="text-meta text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  )
}
