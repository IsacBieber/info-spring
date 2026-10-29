/** 只用于子进程通信测试，不加载或下载模型。 */
import { createInterface } from "node:readline";

console.log("encoder diagnostic");
console.log(JSON.stringify({ ready: true }));
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line) as { id: number; texts: string[] };
  if (request.texts[0] === "hang") return;
  if (request.texts[0] === "exit") process.exit(7);
  const vectors = request.texts[0] === "bad" ? ["AA=="] : request.texts[0] === "count" ? [] : request.texts.map((text) => Buffer.from(new Float32Array([[...text].length, 1]).buffer).toString("base64"));
  console.log(JSON.stringify({ id: request.id, vectors }));
});
