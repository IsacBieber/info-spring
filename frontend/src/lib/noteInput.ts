import type { Node as PMNode } from "@tiptap/pm/model"
import type { EditorState } from "@tiptap/pm/state"

/** 一些候选键只报告 229，isComposing 可能已提前清零。 */
export function isCompositionKey(event: { isComposing: boolean; keyCode: number }, active = false) {
  return active || event.isComposing || event.keyCode === 229
}

// 组合结束与实际输入可能前后颠倒。只确认文字是否上屏，不把事件文字再插进正文。
export function compositionResult(ending: string | undefined, input: string | null, atCaret = false) {
  if (ending === undefined) return undefined
  if (!ending) return input ? undefined : "cancelled"
  return ending === input || atCaret ? "committed" : undefined
}

/** 缺少最终 input 时，须能核对原位置的完整内容。只追加文字不能视为确认。 */
export function recoverComposition(
  ending: string | undefined, input: string | null, provisional: string | null,
  replacement: string | null, matches: (value?: string) => boolean,
) {
  if (matches()) return "cancelled"
  if (ending && matches(ending)) return "committed"
  if (ending === "" && !input && matches("")) return "cancelled"
  if (replacement && provisional && !replacement.includes(provisional) &&
      !provisional.includes(replacement) && matches(replacement)) return "committed"
  return undefined
}

/** 首次选字后取消时，BlockNote 可能只补了一个尾部空段。不能因此多记一版。 */
export function compositionChanged(before: PMNode, after: PMNode, cancelled: boolean) {
  if (before.eq(after)) return false
  if (!cancelled || before.childCount !== 1 || after.childCount !== 1 || !before.sameMarkup(after)) return true
  const original = before.firstChild
  const group = after.firstChild
  const last = group?.lastChild
  if (!original || !group || group.type.name !== "blockGroup" || group.childCount !== original.childCount + 1 ||
      last?.type.name !== "blockContainer" || last.childCount !== 1 ||
      last.firstChild?.type.name !== "paragraph" || last.firstChild.content.size !== 0) return true
  return !original.eq(group.cut(0, group.content.size - last.nodeSize))
}

/** 只恢复被本次取消操作删掉的同一段选区。勾选、格式或其他输入有任何变化都不回填。 */
export function cancelledSelection(
  before: EditorState, after: EditorState, selected: string,
  { from, to }: { from: number; to: number } = before.selection,
) {
  if (!selected || from < 0 || to > before.doc.content.size || to - from !== selected.length ||
      !before.doc.resolve(from).sameParent(before.doc.resolve(to)) || before.doc.textBetween(from, to) !== selected) return
  if (compositionChanged(before.tr.delete(from, to).doc, after.doc, true)) return
  return after.tr.replace(from, from, before.doc.slice(from, to))
}
