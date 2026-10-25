/**
 * 写集的“键”（规则总表 2.3、G18；待解算法问题 P2）。读集的键由 CheckContext.readKeys 给。
 *
 * 写键 = 事件改到的记录，加上能和“不存在”类读集相交的键：
 * - `title:<规范化标题>`（C8 库里没有这个标题）；`abbr:<缩写>`（C13 还没解释过）；`quote:<原文>`（C8 没有重叠引文）。
 * 改走一个标题、一处解释也算写（以前的“不存在”结论因它失效），所以要看改之前的内容：必须在套用事件之前算。
 * 键比字段粗，只会让“需一起撤回”的清单更大，不会漏。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { explainedAbbreviations, normalizeText } from "../../../shared/text";
import { recordText, type LibraryState, type RecordState } from "../engine/state";

function contentKeys(record: Pick<RecordState, "title" | "purpose" | "keyPoints" | "detail">): string[] {
  return [
    `title:${normalizeText(record.title)}`,
    ...explainedAbbreviations(recordText(record)).map((abbreviation) => `abbr:${abbreviation}`),
    ...record.keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [`quote:${keyPoint.cite.source_id}`])),
  ];
}

export function writeKeys(state: LibraryState, event: NewEvent): string[] {
  const keys = new Set<string>();
  const add = (id: string | null | undefined): void => {
    if (typeof id === "string" && id.length > 0) keys.add(id);
  };
  const addContent = (id: string): void => {
    const record = state.records.get(id);
    if (record !== undefined) for (const key of contentKeys(record)) keys.add(key);
  };
  switch (event.type) {
    case "record_created": {
      add(event.payload.record_id);
      add(event.payload.parent_id);
      const keyPoints = event.payload.key_points.map((keyPoint) => ({ kp_id: keyPoint.kp_id, text: keyPoint.text, ...(keyPoint.cite === undefined ? {} : { cite: keyPoint.cite }) }));
      for (const key of contentKeys({ title: event.payload.title, purpose: event.payload.purpose, keyPoints, detail: event.payload.detail })) keys.add(key);
      break;
    }
    case "content_revised": {
      add(event.payload.record_id);
      addContent(event.payload.record_id);
      const value = event.payload.value;
      const text = typeof value === "string" ? value : value !== null && typeof value === "object" && typeof value.text === "string" ? value.text : "";
      if (event.payload.aspect === "title") keys.add(`title:${normalizeText(text)}`);
      for (const abbreviation of explainedAbbreviations(text)) keys.add(`abbr:${abbreviation}`);
      const cite = value !== null && typeof value === "object" ? value.cite : undefined;
      if (cite !== undefined) keys.add(`quote:${cite.source_id}`);
      break;
    }
    case "record_moved":
      add(event.payload.record_id);
      add(event.payload.new_parent_id);
      add(state.records.get(event.payload.record_id)?.parent);
      break;
    case "record_superseded":
      add(event.payload.old_id);
      add(event.payload.new_id);
      for (const child of event.payload.children) add(child.child_id);
      addContent(event.payload.old_id); // 被取代的不再是“有效记录”：它的标题、解释、引文都从“存在”变成“不存在”
      break;
    case "relation_added":
      add(event.payload.from);
      add(event.payload.to);
      break;
    case "relation_withdrawn": {
      const relation = state.relations.get(event.payload.relation_id);
      add(relation?.from);
      add(relation?.to);
      break;
    }
    case "decision_marked":
    case "decision_unmarked":
    case "root_state_updated":
    case "judgment_recorded":
      add(event.payload.record_id);
      break;
    default:
      break;
  }
  return [...keys].sort();
}
