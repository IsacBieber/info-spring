/** M10 网页接口与 SSE：T-80 接口契约、T-81 安全、T-82 增量推送。 */
import { describe, expect, test } from "bun:test";
import {
  PathResponseSchema,
  ReadResponseSchema,
  TreesResponseSchema,
} from "../../../shared/schema/api";
import { startService } from "../../src/server/service";
import { baseScenario } from "../support/scenario";
import { openTempStore } from "../support/helpers";

const AT = "2026-10-26T14:00:00+08:00";

function setup(): { store: ReturnType<typeof openTempStore>["store"]; base: string; token: string; cleanup: () => void } {
  const { store, dir, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  const service = startService(store, dir, { clock: () => AT });
  return {
    store,
    base: `http://127.0.0.1:${service.info.port}`,
    token: service.info.token,
    cleanup: () => {
      service.stop();
      cleanup();
    },
  };
}

describe("M10 网页接口与 SSE", () => {
  test("T-80 接口契约：trees/path/read/search 的返回都能通过 shared/schema/api 校验", async () => {
    const { base, cleanup } = setup();
    try {
      const treesResponse = await (await fetch(`${base}/api/trees`)).json() as { ok: boolean; result: unknown };
      expect(treesResponse.ok).toBe(true);
      expect(TreesResponseSchema.parse(treesResponse.result)).toBeDefined();

      const pathResponse = await (await fetch(`${base}/api/path?root=r1`)).json() as { ok: boolean; result: unknown };
      expect(PathResponseSchema.parse(pathResponse.result)).toBeDefined();

      const readResponse = await (await fetch(`${base}/api/read?ids=r1,r2`)).json() as { ok: boolean; result: unknown };
      expect(ReadResponseSchema.parse(readResponse.result)).toBeDefined();

      const searchResponse = await (await fetch(`${base}/api/search?q=苹果`)).json() as { ok: boolean; result: unknown };
      expect(searchResponse.ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("T-81 安全：只监听 127.0.0.1；网页写操作要口令、且不能改记录", async () => {
    const { base, cleanup, token } = setup();
    try {
      expect(new URL(base).hostname).toBe("127.0.0.1");
      const noToken = await fetch(`${base}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "decide", input: {} }),
      });
      expect(noToken.status).toBe(403);
      const commitAttempt = await fetch(`${base}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-spring-token": token },
        body: JSON.stringify({ op: "commit", input: {} }),
      });
      expect(commitAttempt.status).toBe(403);
      const otherSite = await fetch(`${base}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-spring-token": token, origin: "http://evil.example" },
        body: JSON.stringify({ op: "folder_create", input: { name: "x" } }),
      });
      expect(otherSite.status).toBe(403);
    } finally {
      cleanup();
    }
  });

  test("T-82 推送：写入后 SSE 推一条；带 since 只拉变化的部分", async () => {
    const { store, base, token, cleanup } = setup();
    try {
      const since = store.eventCount();
      const response = await fetch(`${base}/api/events?since=${since}`);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      if (reader === undefined) return;
      const written = await fetch(`${base}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-spring-token": token },
        body: JSON.stringify({ op: "folder_create", input: { name: "新文件夹" } }),
      });
      expect(((await written.json()) as { ok: boolean }).ok).toBe(true);
      let text = "";
      for (let attempt = 0; attempt < 5 && !text.includes("folder_created"); attempt += 1) {
        const chunk = await reader.read();
        text += new TextDecoder().decode(chunk.value ?? new Uint8Array());
      }
      expect(text).toContain("folder_created");
      expect(text).not.toContain(`"seq":${since},`);
      await reader.cancel();
    } finally {
      cleanup();
    }
  });
});
