import { createLeaveGuard } from "./leaveState"

// 同一窗口共用一次离开提醒。桌面端还会通过此标志检查不在前台的笔记。
export const protectChanges = createLeaveGuard(window, pending => {
  document.documentElement.toggleAttribute("data-note-pending", pending)
})
