/**
 * 把库里的内容拆成“可以被命中的单位”，分层处理（不把一条记录当成一整块）：
 *
 * | 层       | 单位                         | 适合的问题                     |
 * |----------|------------------------------|--------------------------------|
 * | title    | 记录标题                     | 记得名字                       |
 * | purpose  | “这是在做什么”               | 模糊地记得是哪方面的事         |
 * | point    | 每条关键结论一个             | 具体结论（“哪个方案快了 20%”）|
 * | status   | 根的目标与进展               | 课题现在到哪了                 |
 * | detail   | 正文按段切块（约 400 字）    | 细节、长文后半段               |
 * | source   | 原文：出处一块，正文按段切块 | 查原话、查出处                 |
 * | note     | 笔记：标题一块，正文按段切块 | 笔记里写过的                   |
 *
 * 每个单位带一句“上下文”（出自哪条记录），给按意思检索用：要点里的“它”“这个方案”离开标题就看不懂。
 * 字面检索只用单位自己的文字，免得标题被每一块重复计分。
 */
import { blocksToPlainText } from "../ops/notes";
import type { LibraryState } from "../engine/state";

export type Layer = "title" | "purpose" | "point" | "status" | "detail" | "source" | "note";
export type EntityKind = "record" | "source" | "note";

export interface Unit {
  /** 全库唯一：实体 + 层 + 序号。 */
  readonly key: string;
  readonly kind: EntityKind;
  readonly id: string;
  readonly layer: Layer;
  /** 单位自己的文字（字面检索、显示片段用）。 */
  readonly text: string;
  /** 送去按意思编码的文字：上下文 + 文字。 */
  readonly embedText: string;
}

/** 正文切块的目标长度（字）。段落先合并到这个长度；单段太长再按句子切，相邻块重叠一句。 */
const CHUNK = 400;
const CHUNK_MAX = 600;

const SENTENCE_END = /(?<=[。！？；!?;])|(?<=\.)\s/u;

/** 长文切块：先按空行、标题、换行分段，再合并短段、切开长段。 */
export function chunkText(text: string): string[] {
  const paragraphs = text
    .split(/\n\s*\n|\n(?=#{1,6}\s)|\n/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const pieces: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length <= CHUNK_MAX) {
      pieces.push(paragraph);
      continue;
    }
    const sentences = paragraph.split(SENTENCE_END).map((part) => part.trim()).filter((part) => part.length > 0);
    let current: string[] = [];
    let length = 0;
    for (const sentence of sentences) {
      if (length + sentence.length > CHUNK && current.length > 0) {
        pieces.push(current.join(""));
        // 重叠一句，免得一句话被切在两块中间、两边都不完整
        const last = current.at(-1) ?? "";
        current = last.length < CHUNK / 2 ? [last] : [];
        length = current.reduce((sum, part) => sum + part.length, 0);
      }
      // 没有句号的超长段：硬切
      if (sentence.length > CHUNK_MAX) {
        for (let start = 0; start < sentence.length; start += CHUNK) pieces.push(sentence.slice(start, start + CHUNK_MAX));
        continue;
      }
      current.push(sentence);
      length += sentence.length;
    }
    if (current.length > 0) pieces.push(current.join(""));
  }
  // 合并相邻短段
  const chunks: string[] = [];
  for (const piece of pieces) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + piece.length + 1 <= CHUNK) chunks[chunks.length - 1] = `${last}\n${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

/** 一个实体当前该有的单位，以及用来判断“变没变”的签名。 */
export interface EntityUnits {
  readonly signature: string;
  readonly units: Unit[];
}

/** 先比较签名；只有实体内容变了，才切正文、展开笔记并分配单位。 */
function entityUnits(signature: string, build: () => Unit[]): EntityUnits {
  let units: Unit[] | undefined;
  return { signature, get units() { return units ??= build(); } };
}

function unitsOf(kind: EntityKind, id: string, context: string, parts: Array<[Layer, string]>): Unit[] {
  const counters = new Map<Layer, number>();
  const units: Unit[] = [];
  for (const [layer, raw] of parts) {
    const text = raw.trim();
    if (text.length === 0) continue;
    const index = counters.get(layer) ?? 0;
    counters.set(layer, index + 1);
    const prefixed = layer === "title" || context.length === 0 ? text : `${context}\n${text}`;
    units.push({ key: `${kind}:${id}:${layer}:${index}`, kind, id, layer, text, embedText: prefixed });
  }
  return units;
}

export function recordUnits(state: LibraryState, id: string): EntityUnits | null {
  const record = state.records.get(id);
  if (record === undefined || !record.valid) return null;
  const signature = JSON.stringify([record.title, record.purpose, record.keyPoints.map((point) => point.text), record.detail, record.goal, record.progress]);
  return entityUnits(signature, () => {
    const context = record.purpose.length > 0 ? `《${record.title}》：${record.purpose}` : `《${record.title}》`;
    const parts: Array<[Layer, string]> = [
      ["title", record.title],
      ["purpose", record.purpose],
      ...record.keyPoints.map((point): [Layer, string] => ["point", point.text]),
      ["status", [record.goal, record.progress].filter((part): part is string => part !== null && part.length > 0).join("\n")],
      ...chunkText(record.detail).map((chunk): [Layer, string] => ["detail", chunk]),
    ];
    // 标题的上下文只用标题本身；其余层都带上“《标题》：目的”
    return unitsOf("record", id, context, parts);
  });
}

export function sourceUnits(state: LibraryState, id: string): EntityUnits | null {
  const source = state.sources.get(id);
  if (source === undefined) return null;
  const signature = JSON.stringify([source.locator, source.text.length]);
  return entityUnits(signature, () => {
    const context = `出处：${source.locator}`;
    const parts: Array<[Layer, string]> = [["title", source.locator], ...chunkText(source.text).map((chunk): [Layer, string] => ["source", chunk])];
    return unitsOf("source", id, context, parts);
  });
}

export function noteUnits(state: LibraryState, id: string): EntityUnits | null {
  const note = state.notes.get(id);
  if (note === undefined || note.trashed) return null;
  const signature = `${note.rev}`;
  return entityUnits(signature, () => {
    const context = `笔记《${note.title}》`;
    const parts: Array<[Layer, string]> = [["title", note.title], ...chunkText(blocksToPlainText(note.blocks)).map((chunk): [Layer, string] => ["note", chunk])];
    return unitsOf("note", id, context, parts);
  });
}
