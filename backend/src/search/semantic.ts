/**
 * 按意思检索：一个小型中文向量模型（默认 bge-small-zh-v1.5 的 8 位量化版，约 24MB，只用 CPU）。
 *
 * - 只在常驻服务里开（cli serve 调 enableSemantic）；测试、命令行直接跑的读操作不开，只有字面检索；
 * - 模型在单独的子进程里跑（encoder-worker.ts，用系统里的 bun 启动）：原生推理库不进主服务，崩了也不连累；
 * - 子进程起不来、模型文件拿不到：不报错，检索照常走字面，search 返回 semantic=false；
 * - 正文向量在后台慢慢算，算好的存进 <库>/search-vectors.db（派生缓存，删了会重算，不是账本）；
 * - 查询向量在调用前异步算好放进缓存（prepareQuery），检索本身仍是同步的。
 *
 * 环境变量：
 *   SPRING_SEMANTIC=off        不开
 *   SPRING_EMBED_MODEL         模型（默认 Xenova/bge-small-zh-v1.5）
 *   SPRING_HF_MIRROR           模型下载镜像（如 https://hf-mirror.com/）
 *   SPRING_SEARCH_THREADS      推理线程数（默认 2）
 *   SPRING_BUN                 用哪个 bun 启动子进程（默认 PATH 里的 bun）
 * 模型文件也可以手动放到 <库>/models/<模型名>/ 下（目录结构同 Hugging Face 仓库）。
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { Library } from "../engine/library";
import type { LibraryState } from "../engine/state";
import { searchIndexOf, type VectorEntry, type VectorSource } from "./engine";
import type { Unit } from "./units";
import { EncoderProcess, type Encoder } from "./encoder-process";

const DEFAULT_MODEL = "Xenova/bge-small-zh-v1.5";
/** BGE 给短查询加的检索提示（模型卡推荐；正文不加）。 */
const QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章：";
/** 余弦低于这个就当不相关（bge-small-zh：无关句子约 0.3，相关约 0.6 以上）。 */
const FLOOR = 0.5;
/** 同库记录之间按向量判重时的下限（doc-to-doc 不带查询前缀，基线余弦比 query-doc 高）。 */
const SIMILAR_FLOOR = 0.75;
const BATCH = 16;
const QUERY_CACHE = 200;
const QUERY_TIMEOUT_MS = 3000;
const START_TIMEOUT_MS = 10 * 60_000;

/** 子进程脚本在哪：源码运行就在本目录；单文件程序里到构建它的仓库找（打包时写进 SPRING_BUILD_ROOT）。 */
function workerScript(): string | null {
  const here = join(import.meta.dir, "encoder-worker.ts");
  if (existsSync(here)) return here;
  const buildRoot = (globalThis as Record<string, unknown>)["SPRING_BUILD_ROOT"];
  if (typeof buildRoot === "string") {
    const built = join(buildRoot, "backend", "src", "search", "encoder-worker.ts");
    if (existsSync(built)) return built;
  }
  return null;
}

/** 用哪个 bun：SPRING_BUN → 源码运行时就是当前这个 bun → PATH 里的 bun。 */
function bunBinary(): string | null {
  const configured = process.env["SPRING_BUN"];
  if (configured !== undefined && configured.length > 0) return configured;
  if (/^bun(\.exe)?$/iu.test(basename(process.execPath))) return process.execPath;
  return Bun.which("bun");
}

export interface SemanticStatus {
  readonly state: "off" | "loading" | "ready" | "failed";
  readonly model: string;
  readonly encoded: number;
  readonly pending: number;
  readonly error: string | null;
}

/** 等待有上限；成功或失败后都撤销定时器，避免遗留十分钟的启动计时。 */
async function within<T>(pending: Promise<T>, milliseconds: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), milliseconds); })]);
  } finally {
    clearTimeout(timer);
  }
}

function startEncoder(home: string, model: string): Encoder {
  const bun = bunBinary();
  const script = workerScript();
  if (bun === null) throw new Error("找不到 bun（设 SPRING_BUN 指定）");
  if (script === null) throw new Error("找不到 encoder-worker.ts（源码仓库不在构建时的位置？）");
  return new EncoderProcess(bun, script, {
    SPRING_EMBED_MODEL: model,
    SPRING_MODELS_DIR: join(home, "models"),
    SPRING_HF_MIRROR: process.env["SPRING_HF_MIRROR"] ?? "",
    SPRING_SEARCH_THREADS: process.env["SPRING_SEARCH_THREADS"] ?? "2",
  });
}

export class Semantic {
  status: SemanticStatus["state"] = "loading";
  error: string | null = null;
  private encoder: Encoder | null = null;
  private readonly vectors = new Map<string, Float32Array>();
  private readonly hashes = new WeakMap<Unit, string>();
  private readonly queries = new Map<string, Float32Array>();
  private readonly preparing = new Map<string, Promise<void>>();
  /** 按内容哈希去重；正在编码的也留在这里，避免重复入队。 */
  private readonly queue = new Map<string, Unit>();
  private working = false;
  private stopped = false;
  private unsubscribe: (() => void) | null = null;
  private db: Database | null = null;
  private vectorVersion = 0;
  private starting: Promise<void> | null = null;
  private cached: {
    state: LibraryState;
    seq: number;
    version: number;
    entries: VectorEntry[];
    recordRep: Map<string, Float32Array>;
  } | null = null;

  constructor(
    private readonly library: Library,
    private readonly home: string,
    readonly model: string,
    private readonly createEncoder: () => Encoder = () => startEncoder(home, model),
  ) {}

  hashOf(unit: Unit): string {
    let hash = this.hashes.get(unit);
    if (hash === undefined) {
      hash = createHash("sha1").update(this.model + "\n" + unit.embedText).digest("hex");
      this.hashes.set(unit, hash);
    }
    return hash;
  }

  start(): Promise<void> {
    if (this.starting === null) this.starting = this.runStart();
    return this.starting;
  }

  private async runStart(): Promise<void> {
    if (this.stopped) return;
    try {
      this.db = new Database(join(this.home, "search-vectors.db"));
      this.db.run("CREATE TABLE IF NOT EXISTS vectors (hash TEXT PRIMARY KEY, vec BLOB NOT NULL)");
      for (const row of this.db.query<{ hash: string; vec: Uint8Array }, []>("SELECT hash, vec FROM vectors").all()) {
        this.vectors.set(row.hash, new Float32Array(row.vec.buffer.slice(row.vec.byteOffset, row.vec.byteOffset + row.vec.byteLength)));
      }
      this.vectorVersion += 1;
      this.encoder = this.createEncoder();
      if (await within(this.encoder.ready, START_TIMEOUT_MS) === null) throw new Error("模型加载超时");
      if (this.stopped) return;
      this.status = "ready";
      const index = searchIndexOf(this.library);
      index.sync(this.library.state);
      this.unsubscribe = index.onNewUnits((units) => this.enqueue(units));
      this.enqueue(index.allUnits());
    } catch (error) {
      if (this.stopped) return;
      this.status = "failed";
      this.error = error instanceof Error ? error.message : String(error);
      this.encoder?.close();
      this.encoder = null;
      this.db?.close();
      this.db = null;
      console.error("[search] 按意思检索没开起来，只用字面检索：" + this.error);
    }
  }

  private enqueue(units: readonly Unit[]): void {
    if (this.stopped) return;
    for (const unit of units) {
      const hash = this.hashOf(unit);
      if (!this.vectors.has(hash) && !this.queue.has(hash)) this.queue.set(hash, unit);
    }
    void this.work();
  }

  /** 后台编码：一批 16 块，算完一批再发下一批，查询可以插队。 */
  private async work(): Promise<void> {
    if (this.working || this.encoder === null || this.stopped) return;
    this.working = true;
    const encoder = this.encoder;
    try {
      while (this.queue.size > 0 && !this.stopped) {
        const batch: Array<[string, Unit]> = [];
        for (const entry of this.queue) {
          batch.push(entry);
          if (batch.length >= BATCH) break;
        }
        const vectors = await encoder.encode(batch.map(([, unit]) => unit.embedText));
        if (this.stopped) return;
        if (vectors.length !== batch.length) throw new Error("编码返回的向量数量不对");
        const db = this.db;
        if (db === null) return;
        const insert = db.prepare("INSERT OR REPLACE INTO vectors (hash, vec) VALUES (?, ?)");
        db.transaction(() => {
          batch.forEach(([hash], row) => {
            const vector = vectors[row]!;
            insert.run(hash, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
          });
        })();
        batch.forEach(([hash], row) => {
          this.vectors.set(hash, vectors[row]!);
          this.queue.delete(hash);
        });
        this.vectorVersion += 1;
      }
    } catch (error) {
      if (!this.stopped) console.error("[search] 后台编码出错（已编码的照常用）：" + (error instanceof Error ? error.message : String(error)));
    } finally {
      this.working = false;
    }
  }

  async prepareQuery(query: string): Promise<void> {
    // 模型还没就绪时直接用字面检索，不把请求排进加载队列。
    if (this.stopped || this.status !== "ready" || this.encoder === null || this.queries.has(query)) return;
    let pending = this.preparing.get(query);
    if (pending === undefined) {
      const encoder = this.encoder;
      pending = Promise.resolve().then(() => encoder.encode([QUERY_PREFIX + query])).then((vectors) => {
        const encoded = vectors[0];
        if (encoded === undefined || this.stopped) return;
        if (this.queries.size >= QUERY_CACHE) {
          const oldest = this.queries.keys().next().value;
          if (oldest !== undefined) this.queries.delete(oldest);
        }
        this.queries.set(query, encoded);
      }).catch(() => undefined).finally(() => this.preparing.delete(query));
      this.preparing.set(query, pending);
    }
    // 本次等待超时后仍接收编码结果：下次同一查询直接命中缓存，不反复排队。
    await within(pending, QUERY_TIMEOUT_MS);
  }

  private aligned(state: LibraryState): { entries: VectorEntry[]; recordRep: Map<string, Float32Array> } | null {
    if (this.stopped || state !== this.library.state) return null;
    const index = searchIndexOf(this.library);
    index.sync(state);
    if (
      this.cached !== null &&
      this.cached.state === state &&
      this.cached.seq === state.seq &&
      this.cached.version === this.vectorVersion
    ) {
      return this.cached;
    }
    const entries: VectorEntry[] = [];
    const recordRep = new Map<string, Float32Array>();
    for (const unit of index.lexical.units) {
      if (unit === undefined) continue;
      const vector = this.vectors.get(this.hashOf(unit));
      if (vector === undefined) continue;
      entries.push({ unit, vector });
      if (unit.kind === "record") {
        // purpose 的 embedText 同时含标题与用途，最能代表整条记录；缺省时回退到 title
        if (unit.layer === "purpose" || (unit.layer === "title" && !recordRep.has(unit.id))) {
          recordRep.set(unit.id, vector);
        }
      }
    }
    this.cached = { state, seq: state.seq, version: this.vectorVersion, entries, recordRep };
    return this.cached;
  }

  source(query: string): VectorSource | null {
    const vector = this.queries.get(query);
    if (this.stopped || vector === undefined || this.vectors.size === 0) return null;
    return {
      query: vector,
      floor: FLOOR,
      vectorOf: (unit) => this.vectors.get(this.hashOf(unit)),
      entriesFor: (state) => this.aligned(state)?.entries,
    };
  }

  /** 用库里已有记录的向量直接当查询向量（零推理，用于复核判重等后台比对）。 */
  recordSource(recordId: string, floor = SIMILAR_FLOOR): VectorSource | null {
    if (this.stopped || this.vectors.size === 0) return null;
    const vector = this.aligned(this.library.state)?.recordRep.get(recordId);
    if (vector === undefined) return null;
    return {
      query: vector,
      floor,
      vectorOf: (unit) => this.vectors.get(this.hashOf(unit)),
      entriesFor: (state) => this.aligned(state)?.entries,
    };
  }

  snapshot(): SemanticStatus {
    if (this.status === "ready" && this.encoder?.closed === true) {
      this.status = "failed";
      this.error = "编码子进程已退出";
    }
    return { state: this.status, model: this.model, encoded: this.vectors.size, pending: this.queue.size, error: this.error };
  }

  close(): void {
    this.stopped = true;
    this.status = "off";
    this.cached = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.queue.clear();
    this.encoder?.close();
    this.encoder = null;
    this.db?.close();
    this.db = null;
  }
}

// 挂在进程全局上：同一个文件被按不同路径加载成两份模块时（脚本、测试里常见），也只认一份
const REGISTRY = Symbol.for("info-spring.semantic");
const registry: WeakMap<object, Semantic> = ((globalThis as Record<symbol, unknown>)[REGISTRY] ??= new WeakMap<object, Semantic>()) as WeakMap<object, Semantic>;

/** 常驻服务启动时调：后台起编码子进程、补算向量。不等它完成。 */
export function enableSemantic(
  library: Library,
  home: string,
  options?: { readonly model?: string; readonly createEncoder?: () => Encoder },
): Semantic | null {
  if (options?.createEncoder === undefined && process.env["SPRING_SEMANTIC"] === "off") return null;
  const existing = registry.get(library);
  if (existing !== undefined) return existing;
  const model = options?.model ?? process.env["SPRING_EMBED_MODEL"] ?? DEFAULT_MODEL;
  const semantic = new Semantic(library, home, model, options?.createEncoder);
  registry.set(library, semantic);
  void semantic.start();
  return semantic;
}

export function disableSemantic(library: Library): void {
  registry.get(library)?.close();
  registry.delete(library);
}

/** 检索前调：把查询向量算好放进缓存（没开、没加载好就直接返回）。 */
export async function prepareQuery(library: Library, query: string): Promise<void> {
  await registry.get(library)?.prepareQuery(query);
}

/** 检索时取：查询向量 + 单位向量；没有就 null（只用字面检索）。 */
export function queryVectors(library: Library, query: string): VectorSource | null {
  return registry.get(library)?.source(query) ?? null;
}

/** 取库里某条记录的已有向量作查询向量；没有就 null（只用字面检索）。 */
export function recordVectors(library: Library, recordId: string, floor?: number): VectorSource | null {
  return registry.get(library)?.recordSource(recordId, floor) ?? null;
}

export function semanticStatus(library: Library): SemanticStatus {
  return registry.get(library)?.snapshot() ?? { state: "off", model: "", encoded: 0, pending: 0, error: null };
}
