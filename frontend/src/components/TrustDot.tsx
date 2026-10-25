import type { Trust } from "@/data/sample"
import { cn } from "@/lib/utils"

export const TRUST_LABEL: Record<Trust, string> = { ok: "有依据", none: "未核实", disputed: "有争议" }

export function TrustDot({ trust, className }: { trust: Trust; className?: string }) {
  return (
    <span
      title={TRUST_LABEL[trust]}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        trust === "ok" && "bg-success",
        trust === "none" && "border border-muted-foreground/60",
        trust === "disputed" && "bg-destructive",
        className,
      )}
    />
  )
}
