/**
 * 按意思检索的编码子进程：主服务用系统里的 bun 启动它（见 semantic.ts），一行一个 JSON 收发。
 * 放在单独进程里：原生推理库只在这里加载，崩了也不连累主服务；单文件程序里也不用带 node_modules。
 *
 * 收：{"id":1,"texts":["…","…"]}
 * 发：{"ready":true,"model":"…"} 一次；之后每个请求回 {"id":1,"vectors":["<base64 float32>", …]} 或 {"id":1,"error":"…"}
 * 启动失败：{"fatal":"…"} 后退出。
 *
 * 环境变量（主服务传过来）：SPRING_EMBED_MODEL、SPRING_MODELS_DIR、SPRING_HF_MIRROR、SPRING_SEARCH_THREADS。
 */
import { pipeline, env } from "@huggingface/transformers";

type Extractor = (texts: string[], options: { pooling: "cls"; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;

const send = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`);
};

const model = process.env["SPRING_EMBED_MODEL"] ?? "Xenova/bge-small-zh-v1.5";
const modelsDir = process.env["SPRING_MODELS_DIR"];
if (modelsDir !== undefined && modelsDir.length > 0) {
  env.cacheDir = modelsDir;
  env.localModelPath = modelsDir;
}
const mirror = process.env["SPRING_HF_MIRROR"];
if (mirror !== undefined && mirror.length > 0) env.remoteHost = mirror.endsWith("/") ? mirror : `${mirror}/`;
const threads = Number(process.env["SPRING_SEARCH_THREADS"] ?? 2);

let extractor: Extractor;
try {
  extractor = (await pipeline("feature-extraction", model, {
    dtype: "q8",
    device: "cpu",
    session_options: { intraOpNumThreads: threads > 0 ? threads : 2, interOpNumThreads: 1 },
  })) as unknown as Extractor;
} catch (error) {
  send({ fatal: error instanceof Error ? error.message : String(error) });
  process.exit(1);
}
send({ ready: true, model });

// 一次只算一个请求（主服务那边已经排好队了）
let buffer = "";
let chain = Promise.resolve();
// 流边界可能落在一个汉字的 UTF-8 字节中间，由流的解码器保留未完成的字节。
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\n");
    if (line.length === 0) continue;
    chain = chain.then(() => handle(line));
  }
});
process.stdin.on("end", () => process.exit(0));

async function handle(line: string): Promise<void> {
  let id: unknown = null;
  try {
    const request = JSON.parse(line) as { id: unknown; texts: string[] };
    id = request.id;
    const output = await extractor(request.texts, { pooling: "cls", normalize: true });
    const dims = output.dims[1] ?? 0;
    const vectors = request.texts.map((_, row) => Buffer.from(output.data.slice(row * dims, (row + 1) * dims).buffer).toString("base64"));
    send({ id, vectors });
  } catch (error) {
    send({ id, error: error instanceof Error ? error.message : String(error) });
  }
}
