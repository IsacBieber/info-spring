/**
 * 规则检查用的只读视图（代码改进方案 3.6）：当前库（内存状态）+ 这一批要写的操作。
 *
 * 规则每读一样东西都经过这里，读集（规则总表 2.3）就自动记下了：
 * ① 令牌里的记录由调用方给；② 规则检查时读到的记录、以及“不存在”这类结论，由 read / negative 记。
 */
import type { LibraryState, RecordState } from "../engine/state";
import type { Ledger } from "../persist/ledger";
import type { CreatePlan, PlannedKeyPoint, PlannedOp, ResolvedRequest } from "./plan";

/** 一条记录“写完之后的样子”，C 组按它检查。 */
export interface Content {
  readonly recordId: string;
  readonly at: string;
  readonly title: string;
  readonly purpose: string;
  readonly keyPoints: readonly PlannedKeyPoint[];
  readonly detail: string;
  readonly isRoot: boolean;
  readonly goal: string | null;
  readonly dupNotes: ReadonlyArray<{ record_id: string; note: string }>;
  /** 这次写入写了哪些文字（C12、C13 只查这些）。 */
  readonly changedTexts: readonly string[];
  readonly titleChanged: boolean;
}

export interface CheckOptions {
  readonly tokenReads: ReadonlyMap<string, number>;
  readonly actor: string;
  /** 问人的回答：问题编号 → 你的原话（D7）。 */
  readonly answers: Readonly<Record<string, string>>;
  /** 这批操作的指纹（D7 核对回答对的是不是这一批）。 */
  readonly fingerprint: string;
  /** B12：这个会话里有进行中的复核。 */
  readonly reviewSession?: string | null;
}

export class CheckContext {
  readonly reads = new Map<string, number>();
  readonly negatives = new Set<string>();
  readonly created: ReadonlyMap<string, CreatePlan>;
  private contentCache: Content[] | null = null;

  constructor(
    readonly state: LibraryState,
    readonly ledger: Ledger,
    readonly request: ResolvedRequest,
    readonly options: CheckOptions,
  ) {
    const created = new Map<string, CreatePlan>();
    for (const op of request.ops) if (op.op === "create") created.set(op.recordId, op);
    this.created = created;
  }

  get ops(): readonly PlannedOp[] {
    return this.request.ops;
  }

  /** 读一条已有记录（记进读集）。 */
  record(id: string): RecordState | undefined {
    const record = this.state.records.get(id);
    if (record !== undefined) this.reads.set(id, record.semantic);
    return record;
  }

  /** 记一个“不存在”的结论（例如“库里没有这个标题”）。 */
  negative(kind: string, value: string): void {
    this.negatives.add(`${kind}:${value}`);
  }

  /** 库里有，或者同一批里新建（B10）。 */
  exists(id: string): boolean {
    return this.created.has(id) || this.state.records.has(id);
  }

  isNew(id: string): boolean {
    return this.created.has(id);
  }

  parentOf(id: string): string | null {
    const created = this.created.get(id);
    if (created !== undefined) return created.parentId;
    return this.state.records.get(id)?.parent ?? null;
  }

  /** 已有的子记录（不含本批新建的）。 */
  existingChildren(id: string): string[] {
    return [...this.state.children.get(id)].sort();
  }

  /** 子记录：已有的 + 本批新建、挂在它下面的。 */
  plannedChildren(id: string): string[] {
    const children = new Set(this.existingChildren(id));
    for (const [childId, op] of this.created) if (op.parentId === id) children.add(childId);
    return [...children];
  }

  sourceText(id: string): string | null {
    return this.request.sourcePlans.find((source) => source.id === id)?.text ?? this.state.sources.get(id)?.text ?? null;
  }

  /** 新建的和被修订的记录写完之后的样子（同一批里对同一条的多处修订按顺序叠上去）。 */
  contents(): readonly Content[] {
    if (this.contentCache === null) this.contentCache = [...createdContents(this.ops), ...revisedContents(this)];
    return this.contentCache;
  }

  /** 读集的键：令牌里的记录 + 检查时读到的记录 + “不存在”类结论。 */
  readKeys(): string[] {
    return [...new Set([...this.options.tokenReads.keys(), ...this.reads.keys(), ...this.negatives])].sort();
  }
}

function createdContents(ops: readonly PlannedOp[]): Content[] {
  return ops.flatMap((op, index) => {
    if (op.op !== "create") return [];
    return [{
      recordId: op.recordId,
      at: `ops[${index}]`,
      title: op.title,
      purpose: op.purpose,
      keyPoints: op.keyPoints,
      detail: op.detail,
      isRoot: op.parentId === null && op.rootState !== null,
      goal: op.rootState?.goal ?? null,
      dupNotes: op.dupNotes,
      changedTexts: [op.title, op.purpose, ...op.keyPoints.map((keyPoint) => keyPoint.text), op.detail],
      titleChanged: true,
    }];
  });
}

/** 修订值里带的引文。 */
export function reviseCite(value: unknown): PlannedKeyPoint["cite"] | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const cite = (value as { cite?: unknown }).cite;
  if (cite === null || typeof cite !== "object") return undefined;
  const sourceId = (cite as { source_id?: unknown }).source_id;
  const quote = (cite as { quote?: unknown }).quote;
  return typeof sourceId === "string" && typeof quote === "string" ? { source_id: sourceId, quote } : undefined;
}

export function revisedText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const text = value !== null && typeof value === "object" ? (value as { text?: unknown }).text : undefined;
  return typeof text === "string" ? text : undefined;
}

interface Draft {
  at: string;
  title: string;
  purpose: string;
  keyPoints: PlannedKeyPoint[];
  detail: string;
  isRoot: boolean;
  goal: string | null;
  changedTexts: string[];
  titleChanged: boolean;
}

function revisedContents(ctx: CheckContext): Content[] {
  const drafts = new Map<string, Draft>();
  ctx.ops.forEach((op, index) => {
    if (op.op !== "revise") return;
    const record = ctx.state.records.get(op.recordId);
    if (record === undefined) return;
    let draft = drafts.get(op.recordId);
    if (draft === undefined) {
      draft = {
        at: `ops[${index}]`,
        title: record.title,
        purpose: record.purpose,
        keyPoints: record.keyPoints.map((keyPoint) => ({ ...keyPoint })),
        detail: record.detail,
        isRoot: record.parent === null && (record.goal !== null || record.progress !== null),
        goal: record.goal,
        changedTexts: [],
        titleChanged: false,
      };
      drafts.set(op.recordId, draft);
    }
    const text = revisedText(op.value);
    if (op.aspect === "title" && text !== undefined) {
      draft.title = text;
      draft.titleChanged = true;
      draft.changedTexts.push(text);
    } else if (op.aspect === "purpose" && text !== undefined) {
      draft.purpose = text;
      draft.changedTexts.push(text);
    } else if (op.aspect === "detail" && text !== undefined) {
      draft.detail = text;
      draft.changedTexts.push(text);
    } else if (op.aspect.startsWith("key:")) {
      const kpId = op.aspect.slice("key:".length);
      const position = draft.keyPoints.findIndex((keyPoint) => keyPoint.kp_id === kpId);
      const current = draft.keyPoints[position];
      if (current !== undefined) {
        const cite = reviseCite(op.value) ?? current.cite;
        const nextText = text ?? current.text;
        draft.keyPoints[position] = { kp_id: kpId, text: nextText, ...(cite === undefined ? {} : { cite }) };
        draft.changedTexts.push(nextText);
      }
    } else if (op.aspect === "key_add") {
      const cite = reviseCite(op.value);
      draft.keyPoints.push({ kp_id: `new${draft.keyPoints.length + 1}`, text: text ?? "", ...(cite === undefined ? {} : { cite }) });
      draft.changedTexts.push(text ?? "");
    } else if (op.aspect.startsWith("key_remove:")) {
      const kpId = op.aspect.slice("key_remove:".length);
      draft.keyPoints = draft.keyPoints.filter((keyPoint) => keyPoint.kp_id !== kpId);
    }
  });
  return [...drafts.entries()].map(([recordId, draft]) => ({ recordId, dupNotes: [], ...draft }));
}
