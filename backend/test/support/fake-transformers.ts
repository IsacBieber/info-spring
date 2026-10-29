/** 只在 encoder-worker 测试子进程中预加载，测试流解码，不运行原生推理。 */
import { mock } from "bun:test";

mock.module("@huggingface/transformers", () => ({
  env: {},
  pipeline: async () => async (texts: string[]) => ({
    dims: [texts.length, 2],
    data: new Float32Array(texts.flatMap((text) => [[...text].length, text.includes("\uFFFD") ? 1 : 0])),
  }),
}));
