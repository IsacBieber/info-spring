import { clsx, type ClassValue } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// 告诉 tailwind-merge 我们自定义的字号令牌（见 index.css 的 --text-*），
// 否则它会把 text-list 和 text-accent-foreground 这类颜色类当成冲突，误删字号
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["badge", "meta", "list", "body", "heading", "title", "display"] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
