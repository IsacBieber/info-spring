import { Monitor, Moon, Sun } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useSettings, type ThemeChoice } from "@/state/settings"

export function ThemeSwitch() {
  const { theme, setTheme } = useSettings()
  return (
    <ToggleGroup type="single" value={theme} onValueChange={(v) => v && setTheme(v as ThemeChoice)} variant="outline" size="default" className="w-full bg-card" aria-label="主题">
      <ToggleGroupItem value="system" aria-label="跟随系统" title="跟随系统" className="flex-1 gap-1.5"><Monitor className="size-4" />系统</ToggleGroupItem>
      <ToggleGroupItem value="light" aria-label="浅色" title="浅色" className="flex-1 gap-1.5"><Sun className="size-4" />浅色</ToggleGroupItem>
      <ToggleGroupItem value="dark" aria-label="深色" title="深色" className="flex-1 gap-1.5"><Moon className="size-4" />深色</ToggleGroupItem>
    </ToggleGroup>
  )
}
