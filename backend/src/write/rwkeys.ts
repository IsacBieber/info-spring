/**
 * 读集与写集的“键”（规则总表 2.3、G18；待解算法问题 P2）。
 *
 * 一次写入的读集 = 令牌里读过的记录 + 程序检查读到的记录 + “不存在”类结论；
 * 写集 = 它的事件改到的记录，再加上能和“不存在”结论相交的键：
 * - `title:<规范化标题>`：C8 “库里没有这个标题”；
 * - `abbr:<缩写>`：C13 “这个缩写还没被解释过”；
 * - `quote:<原文编号>`：C8 “没有记录引了这份原文里重叠的段落”（按整份原文，偏保守）。
 * 撤回时，读写键相交即视为依赖（G18）。键取得比字段粗，只会让“需一起撤回”的清单更大，不会漏。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { normalizeText } from "../../../shared/text";
import type { Store } from "../store/store";
import { abbreviationsIn, explainedIn, recordText } from "./checks";

const RECORD_KEYS = ["record_id", "old_id", "new_id", "from", "to", "parent_id", "new_parent_id"] as const;

function explainedAbbreviations(text: string): string[] {
  return [...new Set(abbreviationsIn(text))].filter((abbreviation) => explainedIn(text, abbreviation));
}

function citedSources(keyPoints: unknown): string[] {
  if (!Array.isArray(keyPoints)) return [];
  return keyPoints.flatMap((keyPoint) => {
    const cite = (keyPoint as { cite?: { source_id?: unknown } } | null)?.cite;
    return typeof cite?.source_id === "string" ? [cite.source_id] : [];
  });
}

/**
 * 一条事件的写键。必须在事件写入之前调用（要看被改记录的旧内容：
 * 改走一个标题或解释，同样会让以前的“不存在”结论失效）。
 */
export function writeKeysForEvent(store: Store, event: NewEvent): string[] {
  const payload = event.payload as unknown as Record<string, unknown>;
  const keys = new Set<string>();
  for (const key of RECORD_KEYS) {
    const value = payload[key];
    if (typeof value === "string") keys.add(value);
  }
  const children = payload["children"];
  if (Array.isArray(children)) {
    for (const child of children) {
      const childId = (child as { child_id?: unknown } | null)?.child_id;
      if (typeof childId === "string") keys.add(childId);
    }
  }
  // 关系撤回：两端
  if (event.type === "relation_withdrawn") {
    const relation = store.getRow("d_p7_relations", "relation_id = ?", [String(payload["relation_id"] ?? "")]);
    if (relation !== null) {
      keys.add(String(relation["from_id"] ?? ""));
      keys.add(String(relation["to_id"] ?? ""));
    }
  }
  const recordId = typeof payload["record_id"] === "string" ? payload["record_id"] : null;
  const old = recordId === null ? null : store.getRow("d_p1_records", "record_id = ?", [recordId]);
  if (old !== null && (event.type === "content_revised" || event.type === "record_created")) {
    keys.add(`title:${normalizeText(String(old["title"] ?? ""))}`);
    for (const abbreviation of explainedAbbreviations(recordText(old))) keys.add(`abbr:${abbreviation}`);
    try {
      for (const source of citedSources(JSON.parse(String(old["key_points"] ?? "[]")))) keys.add(`quote:${source}`);
    } catch {
      // 旧内容解析不了时只靠记录编号
    }
  }
  if (event.type === "record_created") {
    keys.add(`title:${normalizeText(String(payload["title"] ?? ""))}`);
    const text = [payload["title"], payload["purpose"], payload["detail"], ...(Array.isArray(payload["key_points"]) ? payload["key_points"].map((keyPoint) => (keyPoint as { text?: unknown }).text) : [])]
      .map((value) => String(value ?? ""))
      .join("\n");
    for (const abbreviation of explainedAbbreviations(text)) keys.add(`abbr:${abbreviation}`);
    for (const source of citedSources(payload["key_points"])) keys.add(`quote:${source}`);
  }
  if (event.type === "content_revised") {
    const value = payload["value"];
    const text = typeof value === "string" ? value : String((value as { text?: unknown } | null)?.text ?? "");
    if (payload["aspect"] === "title") keys.add(`title:${normalizeText(text)}`);
    for (const abbreviation of explainedAbbreviations(text)) keys.add(`abbr:${abbreviation}`);
    const cite = (value as { cite?: { source_id?: unknown } } | null)?.cite;
    if (typeof cite?.source_id === "string") keys.add(`quote:${cite.source_id}`);
  }
  if (event.type === "record_superseded") {
    // 被取代的记录不再算“有效记录”：它的标题、解释、引文都从“存在”变成“不存在”
    const oldRecord = store.getRow("d_p1_records", "record_id = ?", [String(payload["old_id"] ?? "")]);
    if (oldRecord !== null) {
      keys.add(`title:${normalizeText(String(oldRecord["title"] ?? ""))}`);
      for (const abbreviation of explainedAbbreviations(recordText(oldRecord))) keys.add(`abbr:${abbreviation}`);
      try {
        for (const source of citedSources(JSON.parse(String(oldRecord["key_points"] ?? "[]")))) keys.add(`quote:${source}`);
      } catch {
        // 同上
      }
    }
  }
  keys.delete("");
  return [...keys].sort();
}

/** 读集的键：记录编号 + “不存在”类结论（ReadSet 里已写成 `种类:值`）。 */
export function readKeys(records: Iterable<string>, negatives: Iterable<string>): string[] {
  return [...new Set([...records, ...negatives])].sort();
}
