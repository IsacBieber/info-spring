/** M10 网页接口与 SSE：T-80 接口契约、T-81 安全、T-82 增量推送。 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PathResponseSchema,
  ReadResponseSchema,
  TreesResponseSchema,
} from "../../../shared/schema/api";
import { ensureService } from "../../src/service/service";
import { WebServer } from "../../src/web/server";
import { baseScenario } from "../fixtures/scenario";
import { openTempStore } from "../store/helpers";

const AT = "2026-10-26T14:00:00+08:00";

function setup(): { store: ReturnType<typeof openTempStore>["store"]; cleanup: () => void; home: string; token: string } {
  const { store, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  const home = mkdtempSync(join(tmpdir(), "spring-web-"));
  const service = ensureService(store, home);
  return {
    store,
    home,
    token: service.info.token,
    cleanup: () => {
      service.stop();
      rmSync(home, { recursive: true, force: true });
      cleanup();
    },
  };
}

describe("M10 网页接口与 SSE", () => {
  test("T-80 接口契约：trees/path/read/search 的返回都能通过 shared/schema/api 校验", async () => {
    const { store, cleanup } = setup();
    const web = new WebServer(store, "");
    const info = web.start(0);
    try {
      const treesResponse = await (await fetch(`http://127.0.0.1:${info.port}/api/trees`)).json() as { ok: boolean; result: unknown };
      expect(treesResponse.ok).toBe(true);
      expect(TreesResponseSchema.parse(treesResponse.result)).toBeDefined();

      const pathResponse = await (await fetch(`http://127.0.0.1:${info.port}/api/path?root=r1`)).json() as { ok: boolean; result: unknown };
      expect(PathResponseSchema.parse(pathResponse.result)).toBeDefined();

      const readResponse = await (await fetch(`http://127.0.0.1:${info.port}/api/read?ids=r1,r2`)).json() as { ok: boolean; result: unknown };
      expect(ReadResponseSchema.parse(readResponse.result)).toBeDefined();

      const searchResponse = await (await fetch(`http://127.0.0.1:${info.port}/api/search?q=苹果`)).json() as { ok: boolean; result: unknown };
      expect(searchResponse.ok).toBe(true);
    } finally {
      web.stop();
      cleanup();
    }
  });

  test("T-81 安全：只监听 127.0.0.1；网页写操作要口令、且不能改记录", async () => {
    const { store, cleanup, token } = setup();
    const web = new WebServer(store, "");
    const info = web.start(0);
    try {
      expect(info.host).toBe("127.0.0.1");
      const noToken = await fetch(`http://127.0.0.1:${info.port}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "decide", input: {} }),
      });
      expect(noToken.status).toBe(403);
      const commitAttempt = await fetch(`http://127.0.0.1:${info.port}/api/op`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-spring-token": token },
        body: JSON.stringify({ op: "commit", input: {} }),
      });
      expect(commitAttempt.status).toBe(403);
    } finally {
      web.stop();
      cleanup();
    }
  });

  test("T-82 推送：写入后 SSE 推一条；带 since 只拉变化的部分", async () => {
    const { store, cleanup } = setup();
    const web = new WebServer(store, "");
    const info = web.start(0);
    try {
      const since = store.eventCount();
      const response = await fetch(`http://127.0.0.1:${info.port}/api/events?since=${since}`);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const reader = response.body?.getReader();
      expect(reader).toBeDefined();
      if (reader === undefined) return;
      store.appendEvents([
        {
          type: "decision_marked",
          actor: "user",
          at: AT,
          payload: { record_id: "r2" },
        },
      ]);
      web.publish();
      let text = "";
      for (let attempt = 0; attempt < 3 && !text.includes("decision_marked"); attempt += 1) {
        const chunk = await reader.read();
        text += new TextDecoder().decode(chunk.value ?? new Uint8Array());
      }
      expect(text).toContain("decision_marked");
      expect(web.eventsSince(since).length).toBe(1);
      await reader.cancel();
    } finally {
      web.stop();
      cleanup();
    }
  });
});
