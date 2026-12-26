/**
 * 内存里的当前状态（代码改进方案 3.3）。全部由事件算出；磁盘上只有事件。
 *
 * 一条记录的全部派生值（P1–P9、S1–S6）都在 RecordState 上；关系、原文、笔记各有一张 Map，
 * 另建几个反向索引，让“X 的父、子、被支持者、矛盾方、引用者”都能直接取到（变化矩阵的六个方向）。
 */
import type { EventOf } from "../../../shared/schema/event-schemas";
import { bigrams, explainedAbbreviations, forEachBigram, normalizeText } from "../../../shared/text";

export interface Cite {
  readonly source_id: string;
  readonly quote: string;
}

export interface KeyPoint {
  readonly kp_id: string;
  readonly text: string;
  readonly cite?: Cite;
}

export interface BasisRef {
  readonly record_id: string;
  readonly semantic_version: number;
}

export type RelationType = "支持" | "矛盾" | "引用" | "相关";
export type Verdict = "一致" | "有误" | "不确定";

export interface RecordState {
  readonly id: string;
  // P1 内容
  title: string;
  purpose: string;
  keyPoints: KeyPoint[];
  detail: string;
  goal: string | null;
  progress: string | null;
  basis: BasisRef[] | null;
  parent: string | null;
  /** 加入当前父节点的事件序号（P4 的顺序）。 */
  positionSeq: number;
  // P2 版本
  semantic: number;
  position: number;
  content: number;
  /** P3 每一处最后的作者。 */
  readonly authors: Map<string, string>;
  // P6、P8
  valid: boolean;
  supersededBy: string | null;
  marked: boolean;
  // S1 未解决矛盾数
  contradictions: number;
  // S2 起点
  contentAuthor: string;
  /** 当前内容版本来自哪个被接受的改动（不是评审带进来的为 null；D5 的“你确认过”用）。 */
  contentVia: string | null;
  judgedVersion: number | null;
  verdict: Verdict | null;
  judge: string | null;
  // S3 依据
  evidence: boolean;
  evidenceParent: string | null;
  // S4 待复核
  lastChecked: number;
  lastJudged: number;
  // S5 当前版本已查
  checked: boolean;
  // S6 最近活动
  lastSeq: number;
}

export interface Relation {
  readonly id: string;
  readonly type: RelationType;
  /** 矛盾、相关没有方向，按编号排好（P7）；支持、引用保留方向。 */
  readonly from: string;
  readonly to: string;
  readonly reason: string;
  readonly cite: unknown;
  readonly addedSeq: number;
}

export interface SourceState {
  readonly id: string;
  readonly kind: string;
  readonly locator: string;
  readonly text: string;
  readonly previous: string | null;
}

export interface QuoteRange {
  readonly source_id: string;
  readonly start: number;
  readonly end: number;
  readonly record_id: string;
  readonly kp_id: string;
}

export interface NoteState {
  readonly id: string;
  folder: string;
  title: string;
  blocks: unknown[];
  rev: number;
  /** 当前正文版本的事件时间，仅供显示。旧快照加载时由账本补齐。 */
  savedAt?: string;
  trashed: boolean;
}

export interface FolderState {
  readonly id: string;
  name: string;
  parent: string | null;
}

/** 多值索引：键 → 一组编号。 */
export class Index {
  private readonly map = new Map<string, Set<string>>();
  add(key: string, value: string): void {
    let set = this.map.get(key);
    if (set === undefined) this.map.set(key, (set = new Set()));
    set.add(value);
  }
  delete(key: string, value: string): void {
    const set = this.map.get(key);
    if (set === undefined) return;
    set.delete(value);
    if (set.size === 0) this.map.delete(key);
  }
  get(key: string): ReadonlySet<string> {
    return this.map.get(key) ?? EMPTY;
  }
  /** 排好序的全部内容（测试比较用）。 */
  entries(): Array<[string, string[]]> {
    return [...this.map.entries()].map(([key, values]): [string, string[]] => [key, [...values].sort()]).sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  }
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * 检索用的倒排索引：二元组 → 记录。记录在这里换成整数序号（第一次出现时分配，之后不变），
 * 打分时就能把分数累加进数组，而不是一个以编号为键的 Map（一次检索要累加几十万次）。
 */
export class GramIndex {
  private readonly postings = new Map<string, Set<number>>();
  private readonly ordinals = new Map<string, number>();
  private readonly ids: string[] = [];
  /** 分配过的序号个数（打分数组的长度）。 */
  get size(): number {
    return this.ids.length;
  }
  idOf(ordinal: number): string {
    return this.ids[ordinal] ?? "";
  }
  private ordinalFor(id: string): number {
    let ordinal = this.ordinals.get(id);
    if (ordinal === undefined) this.ordinals.set(id, (ordinal = this.ids.push(id) - 1));
    return ordinal;
  }
  add(gram: string, id: string): void {
    this.addOrdinal(gram, this.ordinalFor(id));
  }
  /** 恢复时直接写倒排集合，由集合去重。空记录和增量路径一样不占序号。 */
  addText(id: string, text: string): void {
    let ordinal: number | undefined;
    forEachBigram(text, gram => this.addOrdinal(gram, ordinal ??= this.ordinalFor(id)));
  }
  private addOrdinal(gram: string, ordinal: number): void {
    let set = this.postings.get(gram);
    if (set === undefined) this.postings.set(gram, (set = new Set()));
    set.add(ordinal);
  }
  delete(gram: string, id: string): void {
    const ordinal = this.ordinals.get(id);
    const set = this.postings.get(gram);
    if (ordinal === undefined || set === undefined) return;
    set.delete(ordinal);
    if (set.size === 0) this.postings.delete(gram);
  }
  get(gram: string): ReadonlySet<number> {
    return this.postings.get(gram) ?? EMPTY_ORDINALS;
  }
  /** 排好序的全部内容（测试比较用）。 */
  entries(): Array<[string, string[]]> {
    return [...this.postings.entries()]
      .map(([gram, set]): [string, string[]] => [gram, [...set].map((ordinal) => this.idOf(ordinal)).sort()])
      .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  }
}

const EMPTY_ORDINALS: ReadonlySet<number> = new Set();

export interface ReviewState {
  readonly runs: Map<string, EventOf<"run_started">>;
  /** 按提出顺序。 */
  readonly proposals: Map<string, EventOf<"proposal_submitted">>;
  /** 按决定顺序（含被撤回的）。 */
  readonly decisions: EventOf<"review_decided">[];
  readonly undone: Set<string>;
  /**
   * 有改动待评审的记录，在改动提出之后被哪些事件改过（G11 判“需重新检查”）。
   * 只记有改动指向的记录，规模受改动数限制。position 为真表示移动（看位置版本），否则是语义变化。
   */
  readonly watch: Map<string, Array<{ seq: number; via: string | null; position: boolean }>>;
  /**
   * 好找、好读成体系目标里看过的单位：目标 → 记录或树根 → 最近一次看过的事件序号（F13）。
   * 和可信的“查过”一样跨轮有效：单位在那之后又被改过，才算没看过。
   */
  readonly seen: Map<string, Map<string, number>>;
}

export interface LibraryState {
  /** 已套用的最后一条事件序号。 */
  seq: number;
  readonly records: Map<string, RecordState>;
  readonly relations: Map<string, Relation>;
  readonly sources: Map<string, SourceState>;
  // 反向索引（变化矩阵的方向）
  readonly children: Index;
  readonly supportOut: Index;
  readonly supportIn: Index;
  readonly contradictionsOf: Index;
  /** 记录 → 它两端的全部关系（任何类型）。 */
  readonly relationsOf: Index;
  /** 记录 → 以它为现状依据的根。 */
  readonly basisOf: Index;
  /** 原文 → 当前引着它的记录（不论有效与否）。 */
  readonly citers: Index;
  /** 依据树：父 → 子。 */
  readonly evidenceChildren: Index;
  /** P9：只含有效记录的引文区间，键是“记录:结论”。 */
  readonly quoteRanges: Map<string, QuoteRange>;
  /** 原文 → 引了它的区间的键（C8“引了重叠的原文”）。 */
  readonly rangesBySource: Index;
  /** 规范化标题 → 有效记录（C8“标题相同”）。 */
  readonly titles: Index;
  /** 缩写 → 有效记录里把它解释过的记录（C13）。 */
  readonly abbreviations: Index;
  /** 检索：字符二元组 → 记录（R11、P1）。含被取代的记录，查询时再按有效性筛。 */
  readonly search: GramIndex;
  /** 标题、缩写、检索三个文字索引是否在随事件维护（批量重放时为假，结束后一次建好：buildTextIndexes）。 */
  textIndexed: boolean;
  readonly notes: Map<string, NoteState>;
  readonly folders: Map<string, FolderState>;
  readonly review: ReviewState;
}

export function createState(): LibraryState {
  return {
    seq: 0,
    records: new Map(),
    relations: new Map(),
    sources: new Map(),
    children: new Index(),
    supportOut: new Index(),
    supportIn: new Index(),
    contradictionsOf: new Index(),
    relationsOf: new Index(),
    basisOf: new Index(),
    citers: new Index(),
    evidenceChildren: new Index(),
    quoteRanges: new Map(),
    rangesBySource: new Index(),
    titles: new Index(),
    abbreviations: new Index(),
    search: new GramIndex(),
    textIndexed: true,
    notes: new Map(),
    folders: new Map(),
    review: { runs: new Map(), proposals: new Map(), decisions: [], undone: new Set(), watch: new Map(), seen: new Map() },
  };
}

/** 是不是根：没有父节点、且有根的现状。 */
export function isRoot(record: RecordState): boolean {
  return record.parent === null && (record.goal !== null || record.progress !== null);
}

/** 全库每条记录所在的根（不在任何树里为 null）：一次遍历，沿父链走过的都记住，O(记录数)。 */
export function allRoots(state: LibraryState): Map<string, string | null> {
  const roots = new Map<string, string | null>();
  for (const start of state.records.values()) {
    if (roots.has(start.id)) continue;
    const chain: string[] = [];
    let cursor: RecordState | undefined = start;
    let root: string | null = null;
    while (cursor !== undefined) {
      const known = roots.get(cursor.id);
      if (known !== undefined) {
        root = known;
        break;
      }
      // 先标记正在走的记录；若内存损坏形成环，再遇到它就按游离处理，避免自检卡死。
      roots.set(cursor.id, null);
      chain.push(cursor.id);
      if (cursor.parent === null) {
        root = isRoot(cursor) ? cursor.id : null;
        break;
      }
      cursor = state.records.get(cursor.parent);
    }
    for (const id of chain) roots.set(id, root);
  }
  return roots;
}

/** S2：当前内容版本最近一次判断为“一致”，且判断者不是这一版的作者。 */
export function isStart(record: RecordState): boolean {
  return record.judgedVersion !== null && record.judgedVersion === record.content && record.verdict === "一致" && record.judge !== record.contentAuthor;
}

/** 依据能不能从它往外推：有效且没有未解决的矛盾。 */
export function isUsable(record: RecordState | undefined): boolean {
  return record !== undefined && record.valid && record.contradictions === 0;
}

/** 子记录，按加入父节点的先后（P4）。 */
export function childrenOf(state: LibraryState, recordId: string): RecordState[] {
  const children: RecordState[] = [];
  for (const id of state.children.get(recordId)) {
    const record = state.records.get(id);
    if (record !== undefined) children.push(record);
  }
  if (children.length > 1) children.sort((left, right) => left.positionSeq - right.positionSeq || (left.id < right.id ? -1 : 1));
  return children;
}

/** 一条记录的全部正文文字（检索、C13 用）。 */
export function recordText(record: Pick<RecordState, "title" | "purpose" | "keyPoints" | "detail">): string {
  return [record.title, record.purpose, ...record.keyPoints.map((keyPoint) => keyPoint.text), record.detail].join("\n");
}

/** 记录在“标题、缩写、检索”三个索引里的样子；改记录前后各取一次，差多少改多少。 */
export interface IndexedForm {
  readonly title: string | null;
  readonly abbreviations: readonly string[];
  readonly grams: ReadonlySet<string>;
}

export function indexedForm(record: RecordState | undefined): IndexedForm {
  if (record === undefined) return { title: null, abbreviations: [], grams: new Set() };
  const text = recordText(record);
  return {
    title: record.valid ? normalizeText(record.title) : null,
    abbreviations: record.valid ? explainedAbbreviations(text) : [],
    grams: bigrams(text),
  };
}

export function reindex(state: LibraryState, id: string, before: IndexedForm, after: IndexedForm): void {
  if (before.title !== after.title) {
    if (before.title !== null) state.titles.delete(before.title, id);
    if (after.title !== null) state.titles.add(after.title, id);
  }
  for (const abbreviation of before.abbreviations) if (!after.abbreviations.includes(abbreviation)) state.abbreviations.delete(abbreviation, id);
  for (const abbreviation of after.abbreviations) if (!before.abbreviations.includes(abbreviation)) state.abbreviations.add(abbreviation, id);
  for (const gram of before.grams) if (!after.grams.has(gram)) state.search.delete(gram, id);
  for (const gram of after.grams) if (!before.grams.has(gram)) state.search.add(gram, id);
}

/** 一次建好全部文字索引（批量重放、快照恢复之后）。调用时这三个索引应是空的。 */
export function buildTextIndexes(state: LibraryState): void {
  for (const record of state.records.values()) {
    const text = recordText(record);
    if (record.valid) {
      state.titles.add(normalizeText(record.title), record.id);
      for (const abbreviation of explainedAbbreviations(text)) state.abbreviations.add(abbreviation, record.id);
    }
    state.search.addText(record.id, text);
  }
  state.textIndexed = true;
}
