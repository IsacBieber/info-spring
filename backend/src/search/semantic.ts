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
import { searchIndexOf, type VectorSource } from "./engine";
import type { Unit } from "./units";

const DEFAULT_MODEL = "Xenova/bge-small-zh-v1.5";
/** BGE 给短查询加的检索提示（模型卡推荐；正文不加）。 */
const QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章：";
/** 余弦低于这个就当不相关（bge-small-zh：无关句子约 0.3，相关约 0.6 以上）。 */
const FLOOR = 0.5;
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

interface Pending {
  resolve: (vectors: Float32Array[]) => void;
  reject: (error: Error) => void;
}

/** 和编码子进程说话：一行一个 JSON。 */
class EncoderProcess {
  private readonly child: ReturnType<typeof Bun.spawn>;
  private readonly waiting = new Map<number, Pending>();
  private nextId = 1;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  readonly ready: Promise<void>;
  closed = false;

  constructor(bun: string, script: string, env: Record<string, string>) {
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.child = Bun.spawn([bun, script], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: { ...process.env, ...env } });
    void this.readLines();
    void this.child.exited.then((code) => {
      this.closed = true;
      const error = new Error(`编码子进程退出了（${code}）`);
      this.readyReject?.(error);
      for (const pending of this.waiting.values()) pending.reject(error);
      this.waiting.clear();
    });
  }

  private async readLines(): Promise<void> {
    const stdout = this.child.stdout;
    if (!(stdout instanceof ReadableStream)) return;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of stdout) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.startsWith("{")) this.onMessage(line);
      }
    }
  }

  private onMessage(line: string): void {
    let message: { ready?: boolean; fatal?: string; id?: number; vectors?: string[]; error?: string };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return; // 推理库自己打的日志
    }
    if (message.ready === true) {
      this.readyResolve?.();
      return;
    }
    if (message.fatal !== undefined) {
      this.readyReject?.(new Error(message.fatal));
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.waiting.get(message.id);
    if (pending === undefined) return;
    this.waiting.delete(message.id);
    if (message.error !== undefined) {
      pending.reject(new Error(message.error));
      return;
    }
    pending.resolve(
      (message.vectors ?? []).map((encoded) => {
        const bytes = Buffer.from(encoded, "base64");
        return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      }),
    );
  }

  encode(texts: string[]): Promise<Float32Array[]> {
    const stdin = this.child.stdin;
    if (this.closed || stdin === undefined || typeof stdin === "number") return Promise.reject(new Error("编码子进程已退出"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      stdin.write(`${JSON.stringify({ id, texts })}\n`);
      stdin.flush();
    });
  }

  close(): void {
    this.closed = true;
    try {
      const stdin = this.child.stdin;
      if (stdin !== undefined && typeof stdin !== "number") stdin.end();
      this.child.kill();
    } catch {
      // 已经退了
    }
  }
}

class Semantic {
  status: SemanticStatus["state"] = "loading";
  error: string | null = null;
  private encoder: EncoderProcess | null = null;
  private readonly vectors = new Map<string, Float32Array>();
  private readonly hashes = new WeakMap<Unit, string>();
  private readonly queries = new Map<string, Float32Array>();
  private readonly queue: Unit[] = [];
  private working = false;
  private db: Database | null = null;

  constructor(
    private readonly library: Library,
    private readonly home: string,
    readonly model: string,
  ) {}

  hashOf(unit: Unit): string {
    let hash = this.hashes.get(unit);
    if (hash === undefined) {
      hash = createHash("sha1").update(`${this.model}\n${unit.embedText}`).digest("hex");
      this.hashes.set(unit, hash);
    }
    return hash;
  }

  async start(): Promise<void> {
    try {
      this.db = new Database(join(this.home, "search-vectors.db"));
      this.db.run("CREATE TABLE IF NOT EXISTS vectors (hash TEXT PRIMARY KEY, vec BLOB NOT NULL)");
      for (const row of this.db.query<{ hash: string; vec: Uint8Array }, []>("SELECT hash, vec FROM vectors").all()) {
        this.vectors.set(row.hash, new Float32Array(row.vec.buffer.slice(row.vec.byteOffset, row.vec.byteOffset + row.vec.byteLength)));
      }
      const bun = bunBinary();
      const script = workerScript();
      if (bun === null) throw new Error("找不到 bun（设 SPRING_BUN 指定）");
      if (script === null) throw new Error("找不到 encoder-worker.ts（源码仓库不在构建时的位置？）");
      this.encoder = new EncoderProcess(bun, script, {
        SPRING_EMBED_MODEL: this.model,
        SPRING_MODELS_DIR: join(this.home, "models"),
        SPRING_HF_MIRROR: process.env["SPRING_HF_MIRROR"] ?? "",
        SPRING_SEARCH_THREADS: process.env["SPRING_SEARCH_THREADS"] ?? "2",
      });
      await Promise.race([this.encoder.ready, new Promise((_, reject) => setTimeout(() => reject(new Error("模型加载超时")), START_TIMEOUT_MS))]);
      this.status = "ready";
      const index = searchIndexOf(this.library);
      index.sync(this.library.state);
      index.onNewUnits((units) => this.enqueue(units));
      this.enqueue(index.allUnits());
    } catch (error) {
      this.status = "failed";
      this.error = error instanceof Error ? error.message : String(error);
      this.encoder?.close();
      this.encoder = null;
      console.error(`[search] 按意思检索没开起来，只用字面检索：${this.error}`);
    }
  }

  private enqueue(units: readonly Unit[]): void {
    for (const unit of units) if (!this.vectors.has(this.hashOf(unit))) this.queue.push(unit);
    void this.work();
  }

  /** 后台编码：一批 16 块，算完一批再发下一批，查询可以插队。 */
  private async work(): Promise<void> {
    if (this.working || this.encoder === null) return;
    this.working = true;
    try {
      while (this.queue.length > 0 && this.encoder !== null) {
        const batch: Unit[] = [];
        while (batch.length < BATCH && this.queue.length > 0) {
          const unit = this.queue.shift();
          if (unit !== undefined && !this.vectors.has(this.hashOf(unit))) batch.push(unit);
        }
        if (batch.length === 0) continue;
        const vectors = await this.encoder.encode(batch.map((unit) => unit.embedText));
        const insert = this.db?.prepare("INSERT OR REPLACE INTO vectors (hash, vec) VALUES (?, ?)");
        batch.forEach((unit, row) => {
          const vector = vectors[row];
          if (vector === undefined) return;
          const hash = this.hashOf(unit);
          this.vectors.set(hash, vector);
          insert?.run(hash, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength));
        });
      }
    } catch (error) {
      console.error(`[search] 后台编码出错（已编码的照常用）：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.working = false;
    }
  }

  async prepareQuery(query: string): Promise<void> {
    if (this.encoder === null || this.queries.has(query)) return;
    const encoded = await Promise.race([
      this.encoder.encode([`${QUERY_PREFIX}${query}`]).then((vectors) => vectors[0] ?? null).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), QUERY_TIMEOUT_MS)),
    ]);
    if (encoded === null) return;
    if (this.queries.size >= QUERY_CACHE) {
      const oldest = this.queries.keys().next().value;
      if (oldest !== undefined) this.queries.delete(oldest);
    }
    this.queries.set(query, encoded);
  }

  source(query: string): VectorSource | null {
    const vector = this.queries.get(query);
    if (vector === undefined || this.vectors.size === 0) return null;
    return { query: vector, floor: FLOOR, vectorOf: (unit) => this.vectors.get(this.hashOf(unit)) };
  }

  snapshot(): SemanticStatus {
    return { state: this.status, model: this.model, encoded: this.vectors.size, pending: this.queue.length, error: this.error };
  }

  close(): void {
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
export function enableSemantic(library: Library, home: string): void {
  if (process.env["SPRING_SEMANTIC"] === "off" || registry.has(library)) return;
  const semantic = new Semantic(library, home, process.env["SPRING_EMBED_MODEL"] ?? DEFAULT_MODEL);
  registry.set(library, semantic);
  void semantic.start();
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

export function semanticStatus(library: Library): SemanticStatus {
  return registry.get(library)?.snapshot() ?? { state: "off", model: "", encoded: 0, pending: 0, error: null };
}
