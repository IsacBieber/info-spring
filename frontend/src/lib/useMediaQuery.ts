import { useSyncExternalStore } from "react"

// 随窗口变化的媒体查询，例如是否宽屏、是否开启了“减少动态效果”
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query)
      mq.addEventListener("change", onChange)
      return () => mq.removeEventListener("change", onChange)
    },
    () => window.matchMedia(query).matches,
  )
}

// 与主导航同一断点：主导航是侧栏时，目录栏也内嵌在页面里；更窄（手机）时才改用抽屉
export const WIDE = "(min-width: 768px)"
export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)"
