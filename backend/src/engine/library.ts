/**
 * 一个库 = 账本（磁盘，只追加）+ 当前状态（内存，由事件算出）。代码改进方案第 3 节。
 *
 * 写入只有一条路：一个 SQLite 事务里追加事件和附带的记录（读写集、调用记录、回执……），
 * 同一个事务里把事件套用到内存；任何一步出错，事务回滚、内存从账本重建，两边都回到写入前。
 * 磁盘是唯一的真相，内存只是它的计算结果。
 */
import { parseEvent, type TypedEvent } from "../../../shared/schema/event-schemas";
import type { NewEvent, StoredEvent } from "../../../shared/schema/events";
import { Ledger, type StoredSource } from "../persist/ledger";
import { apply, RevisionChecks } from "./apply";
import { diffDigests, digestState, type TableDigest } from "./digest";
import { restoreState, serializeState } from "./snapshot";
import { buildTextIndexes, createState, type LibraryState } from "./state";
import { renderViews, type Views } from "./views";

export interface ReadRef {
  readonly record_id: string;
  readonly semantic_version: number;
}

export interface LibraryOptions {
  /** 每套用多少条事件存一个快照。 */
  readonly snapshotEvery?: number;
}

export interface VerifyReport {
  readonly ok: boolean;
  readonly seq: number;
  readonly mismatches: Array<{ table: string; buckets: number[] }>;
}

export interface WriteOptions {
  /** 和事件同一个事务里要写的别的东西（读写集、调用记录、回执）；拿到的是刚分配了序号的事件。 */
  readonly extra?: (stored: readonly StoredEvent[]) => void;
  /** 测试 T-11 用：在某一步之后抛错，验证回滚。 */
  readonly failAfter?: "append" | "apply";
}

const TOKEN_LIMIT = 10_000;

export class Library {
  private current: LibraryState;
  private readonly tokens = new Map<string, readonly ReadRef[]>();
  private tokenCounter = 0;
  private readonly tokenPrefix = `tok${Date.now().toString(36)}`;
  private lastSnapshotSeq: number;
  private readonly snapshotEvery: number;

  private constructor(readonly ledger: Ledger, options: LibraryOptions) {
    this.snapshotEvery = options.snapshotEvery ?? 10_000;
    this.current = this.load();
    this.lastSnapshotSeq = this.ledger.latestSnapshotSeq();
  }

  static open(path: string, options: LibraryOptions = {}): Library {
    return new Library(Ledger.open(path), options);
  }

  get state(): LibraryState {
    return this.current;
  }

  get db(): Ledger["db"] {
    return this.ledger.db;
  }

  close(): void {
    if (this.current.seq > this.lastSnapshotSeq) this.snapshot();
    this.ledger.close();
  }

  // ---- 恢复 ------------------------------------------------------------------

  private typed(stored: StoredEvent, text?: string): TypedEvent {
    if (stored.type !== "source_captured") return parseEvent(stored);
    const sourceId = String(stored.payload["source_id"] ?? "");
    return parseEvent({ ...stored, payload: { ...stored.payload, text: text ?? this.ledger.sourceText(sourceId) ?? "" } });
  }

  /** 从 afterSeq 的快照（没有就从空状态）接着套用之后的事件，跳过作废的。 */
  private replayFrom(start: LibraryState, voided: ReadonlySet<number>): LibraryState {
    const state = start;
    state.textIndexed = false; // 文字索引只给查询用，重放完再一次建好，比逐条维护快得多
    const checks = new RevisionChecks();
    for (const stored of this.ledger.iterateEvents(state.seq)) {
      if (!voided.has(stored.seq)) apply(state, this.typed(stored), checks);
      state.seq = stored.seq;
    }
    checks.flush(state);
    return state;
  }

  private load(beforeSeq = Number.MAX_SAFE_INTEGER): LibraryState {
    const snapshot = this.ledger.snapshotAtOrBefore(beforeSeq);
    const start = snapshot === null ? createState() : restoreState(snapshot.state, (id) => this.ledger.sourceText(id) ?? "", { deferTextIndexes: true });
    const state = this.replayFrom(start, this.ledger.voided());
    if (snapshot && [...state.notes.values()].some(note => note.savedAt === undefined)) {
      const saved = this.ledger.noteSavedTimes(state.seq);
      for (const note of state.notes.values()) note.savedAt ??= saved.get(note.id) ?? "";
    }
    // 只有要接着读写的状态需要检索索引。全量自检比较所有派生表，摘要不读取检索索引。
    buildTextIndexes(state);
    return state;
  }

  /** 内存从账本重建（写入失败、撤回作废事件之后）。 */
  reload(fromSeq?: number): void {
    if (fromSeq !== undefined) this.ledger.dropSnapshotsFrom(fromSeq);
    this.current = this.load(fromSeq === undefined ? Number.MAX_SAFE_INTEGER : fromSeq - 1);
    this.lastSnapshotSeq = Math.min(this.lastSnapshotSeq, this.current.seq);
  }

  // ---- 写入 ------------------------------------------------------------------

  /** 唯一的写入口：追加事件 + 同事务的附带记录 + 套用到内存。返回存下的事件。 */
  write(events: readonly NewEvent[], options: WriteOptions = {}): StoredEvent[] {
    let stored: StoredEvent[] = [];
    try {
      this.ledger.transaction(() => {
        stored = this.ledger.appendEvents(events);
        if (options.failAfter === "append") throw new Error("注入的失败：append 之后");
        options.extra?.(stored);
        stored.forEach((event, index) => {
          const input = events[index];
          apply(this.current, this.typed(event, input?.type === "source_captured" ? input.payload.text : undefined));
        });
        if (options.failAfter === "apply") throw new Error("注入的失败：apply 之后");
      });
    } catch (caught) {
      this.reload();
      throw caught;
    }
    if (this.current.seq - this.lastSnapshotSeq >= this.snapshotEvery) this.snapshot();
    return stored;
  }

  /** 测试与迁移用：直接写入事件（不经检查），返回序号。 */
  appendEvents(events: readonly NewEvent[], options: WriteOptions = {}): number[] {
    return this.write(events, options).map((event) => event.seq);
  }

  /** 在一个事务里做一组写入；任何一步出错，全部回滚、内存重建。 */
  atomically<T>(body: () => T): T {
    try {
      return this.ledger.transaction(body);
    } catch (caught) {
      this.reload();
      throw caught;
    }
  }

  snapshot(): void {
    this.ledger.saveSnapshot(this.current.seq, JSON.stringify(digestState(this.current)), serializeState(this.current));
    this.lastSnapshotSeq = this.current.seq;
  }

  // ---- 读 --------------------------------------------------------------------

  eventCount(): number {
    return this.ledger.lastSeq();
  }

  readEvents(afterSeq = 0): StoredEvent[] {
    return this.ledger.readEvents(afterSeq);
  }

  readSources(): StoredSource[] {
    return this.ledger.readSources();
  }

  sourceText(sourceId: string): string | null {
    return this.current.sources.get(sourceId)?.text ?? null;
  }

  voidedSeqs(): Set<number> {
    return this.ledger.voided();
  }

  semanticVersion(recordId: string): number | null {
    return this.current.records.get(recordId)?.semantic ?? null;
  }

  views(): Views {
    return renderViews(this.current);
  }

  /** 测试用的别名：派生值的表格视图。 */
  dumpTables(): Views {
    return this.views();
  }

  digest(): Record<string, TableDigest> {
    return digestState(this.current);
  }

  // ---- 读取令牌（B4/B5）：只在内存里，服务重启后作废，Agent 重读即可 -------------

  issueToken(reads: readonly ReadRef[], _at?: string): string {
    this.tokenCounter += 1;
    const token = `${this.tokenPrefix}_${this.tokenCounter}`;
    this.tokens.set(token, [...reads]);
    if (this.tokens.size > TOKEN_LIMIT) {
      const oldest = this.tokens.keys().next().value;
      if (oldest !== undefined) this.tokens.delete(oldest);
    }
    return token;
  }

  tokenReads(token: string): readonly ReadRef[] | null {
    return this.tokens.get(token) ?? null;
  }

  // ---- 编号 ------------------------------------------------------------------

  private uniqueId(prefix: string, counter: string, used: (id: string) => boolean): string {
    for (;;) {
      const id = `${prefix}${this.ledger.nextCounter(counter)}`;
      if (!used(id)) return id;
    }
  }

  /** 新记录编号：跳过任何出现过的编号（含已作废事件里的），编号永不重复。 */
  nextRecordId(): string {
    return this.uniqueId("r", "seq.record", (id) => this.current.records.has(id) || this.usedInEvents("record_created", "$.record_id", id));
  }

  nextRelationId(): string {
    return this.uniqueId("rel", "seq.relation", (id) => this.current.relations.has(id) || this.usedInEvents("relation_added", "$.relation_id", id));
  }

  nextProposalId(): string {
    return this.uniqueId("p", "seq.proposal", (id) => this.current.review.proposals.has(id) || this.usedInEvents("proposal_submitted", "$.proposal_id", id));
  }

  nextQuestionId(): string {
    return `q${this.ledger.nextCounter("seq.question")}`;
  }

  nextCallId(): string {
    return `call${this.ledger.nextCounter("seq.call")}`;
  }

  nextRunSequence(): number {
    return this.ledger.nextCounter("seq.run");
  }

  private usedInEvents(type: string, path: string, id: string): boolean {
    return this.db.query(`SELECT 1 FROM events WHERE type = ? AND json_extract(payload, '${path}') = ? LIMIT 1`).get(type, id) !== null;
  }

  // ---- 自检（事件与派生值 4.4） ----------------------------------------------------

  /** 从头重放（不用快照）得到的状态，与内存里的逐表比摘要。 */
  verify(): VerifyReport {
    const replayed = this.replayFrom(createState(), this.ledger.voided());
    const mismatches = diffDigests(this.digest(), digestState(replayed));
    return { ok: mismatches.length === 0, seq: this.current.seq, mismatches };
  }

  /** 最近的快照：恢复出来再套之后的事件，与内存比摘要（快照本身也要能对上）。 */
  verifySnapshot(): VerifyReport {
    const restored = this.load();
    const mismatches = diffDigests(this.digest(), digestState(restored));
    return { ok: mismatches.length === 0, seq: this.current.seq, mismatches };
  }
}
