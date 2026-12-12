export const monthDay = (iso: string) => {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? iso : `${t.getMonth() + 1} 月 ${t.getDate()} 日`
}
export const clock = (iso: string) => {
  const t = new Date(iso)
  return Number.isNaN(t.getTime()) ? "" : `${monthDay(iso)} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`
}
