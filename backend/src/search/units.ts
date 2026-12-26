/**
 * 把库里的内容拆成“可以被命中的单位”，分层处理（不把一条记录当成一整块）：
 *
 * | 层       | 单位                         | 适合的问题                     |
 * |----------|------------------------------|--------------------------------|
 * | title    | 记录标题                     | 记得名字                       |
 * | purpose  | “这是在做什么”               | 模糊地记得是哪方面的事         |
 * | point    | 每条关键结论一个             | 具体结论（“哪个方案快了 20%”）|
 * | status   | 根的目标与进展               | 课题现在到哪了                 |
 * | detail   | 正文按段切块（约 320 字）    | 细节、长文后半段               |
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
  /** 分块时第一块保留原段供跨块原句匹配，后续块用 null 表示已检查，普通短段无需额外存储。 */
  readonly whole?: string | null;
  /** 送去按意思编码的文字：上下文 + 文字。 */
  readonly embedText: string;
}

// 给 BGE 的 512 个 token 留出标题、用途、标点和特殊标记的空间。
// 按 UTF-16 长度取保守上限，硬切时不要截断一对代理项。
const CHUNK_MAX = 360;
const CONTEXT_MAX = 108;
const OVERLAP = 42;

function boundary(text: string, at: number): number {
  return at > 0 && /[\uDC00-\uDFFF]/u.test(text[at] ?? "") ? at - 1 : at;
}

/** 优先在段尾、句尾切，超长连续段保留一小段上下文。英文空格和句号原样保留。 */
export function chunkText(text: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = boundary(text, Math.min(start + CHUNK_MAX, text.length));
    let next = end;
    if (end < text.length) {
      const lower = start + Math.floor(CHUNK_MAX * 0.6);
      let sentence = 0, space = 0;
      for (let i = end - 1; i >= lower; i--) {
        const char = text[i]!;
        if (char === "\n") { sentence = i + 1; break; }
        if (!sentence && (/[。！？；!?;]/u.test(char) || (char === "." && /\s/u.test(text[i + 1]!)))) sentence = i + 1;
        if (!space && /\s/u.test(char)) space = i + 1;
      }
      end = sentence || space || end;
      next = sentence || boundary(text, end - OVERLAP);
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    start = next;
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
  const prefix = context.slice(0, boundary(context, CONTEXT_MAX));
  for (const [layer, raw] of parts) {
    const whole = raw.trim();
    if (!whole) continue;
    const chunks = whole.length > CHUNK_MAX && layer !== "title" ? chunkText(whole) : [whole];
    for (const [i, text] of chunks.entries()) {
      const index = counters.get(layer) ?? 0;
      counters.set(layer, index + 1);
      const embedText = layer === "title" || !prefix ? text : `${prefix}\n${text}`;
      units.push({
        key: `${kind}:${id}:${layer}:${index}`, kind, id, layer, text, embedText,
        ...(chunks.length > 1 ? { whole: i === 0 ? whole : null } : {}),
      });
    }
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
      ["detail", record.detail],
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
    const parts: Array<[Layer, string]> = [["title", source.locator], ["source", source.text]];
    return unitsOf("source", id, context, parts);
  });
}

export function noteUnits(state: LibraryState, id: string): EntityUnits | null {
  const note = state.notes.get(id);
  if (note === undefined || note.trashed) return null;
  const signature = `${note.rev}`;
  return entityUnits(signature, () => {
    const context = `笔记《${note.title}》`;
    const parts: Array<[Layer, string]> = [["title", note.title], ["note", blocksToPlainText(note.blocks)]];
    return unitsOf("note", id, context, parts);
  });
}
