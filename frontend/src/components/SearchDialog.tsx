import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"

export function SearchDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { records, d } = useData()
  const { go } = useUi()
  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="搜索记录" description="按标题和关键结论搜索">
      <CommandInput placeholder="搜索标题、关键结论……" />
      <CommandList>
        <CommandEmpty>没有找到匹配的记录。</CommandEmpty>
        <CommandGroup heading="记录">
          {records
            .filter((r) => d.isCurrent(r.id))
            .map((r) => (
              <CommandItem
                key={r.id}
                value={[r.title, r.purpose, ...r.keyPoints.map((k) => k.text)].join(" ")}
                onSelect={() => {
                  onOpenChange(false)
                  go("library", r.id)
                }}
              >
                <div className="min-w-0">
                  <div className="truncate">{r.title}</div>
                  <div className="truncate text-meta text-muted-foreground">
                    {d.ancestors(r.id).slice(0, -1).map((a) => a.title).join(" / ") || "顶层"}
                  </div>
                </div>
              </CommandItem>
            ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
