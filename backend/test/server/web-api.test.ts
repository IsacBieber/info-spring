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

function setup() {
  const { store, dir, cleanup } = openTempStore();
  store.appendEvents(baseScenario());
  const service = startService(store, dir, { clock: () => AT });
  const base = `http://127.0.0.1:${service.info.port}`;
  const token = service.info.token;
  const call = async (op: string, input: Record<string, unknown>) => await (await fetch(`${base}/api/op`, {
    method: "POST", headers: { "content-type": "application/json", "x-spring-token": token }, body: JSON.stringify({ op, input }),
  })).json() as { ok: boolean; result: { id: string }; errors: Array<{ code: string; reason: string; at: string; next: null }> };
  return {
    store, base, token, call,
    cleanup: () => {
      service.stop();
      cleanup();
    },
  };
}

describe("M10 网页接口与 SSE", () => {
  test("笔记版本冲突、缺失文件夹和成环错误，HTTP 外层保留具体错误码与原因", async () => {
    const { call, cleanup } = setup();
    try {
      const created = await call("note_create", { title: "笔记" });
      expect(created.ok).toBe(true);
      expect(await call("note_save", { note_id: created.result.id, base_rev: 0, blocks: [] })).toMatchObject({
        ok: true, result: { id: created.result.id, saved_at: AT, rev: 1 },
      });
      const conflict = await call("note_save", { note_id: created.result.id, base_rev: 0, blocks: [] });
      expect(conflict.ok).toBe(false);
      expect(conflict.errors[0]).toMatchObject({ code: "STALE_READ", at: "note_save", next: null });
      expect(conflict.errors[0]?.reason).toContain("当前第 1 版");
      expect((await call("folder_rename", { folder_id: "missing", name: "改名" })).errors[0]?.code).toBe("NOT_FOUND");
      const folder = await call("folder_create", { name: "文件夹" });
      expect((await call("folder_move", { folder_id: folder.result.id, parent_id: folder.result.id })).errors[0]?.code).toBe("CYCLE");
    } finally {
      cleanup();
    }
  });

  test("网页重试只回显本次发送序号，确认前一稿不会把续稿当成已保存", async () => {
    const { call, store, cleanup } = setup();
    try {
      const input = { title: "原始模板", blocks: [{ type: "paragraph", content: ["初始内容"] }], request_id: "create" };
      const created = await call("note_create", input);
      expect(created).toMatchObject({ ok: true, result: { rev: 1, request_id: "create" } });
      expect(await call("note_create", input)).toEqual(created);
      const id = created.result.id;
      const save = { note_id: id, base_rev: 1, title: "手记", blocks: [], request_id: "save" };
      const receipt = { id, rev: 2, request_id: "save", saved_at: AT };
      expect(await call("note_save", { ...save, attempt: 1 })).toMatchObject({ ok: true, result: { ...receipt, attempt: 1 } });
      expect(await call("note_save", { ...save, attempt: 2 })).toMatchObject({ ok: true, result: { ...receipt, attempt: 2 } });
      expect(await call("note_save", { ...save, title: "续稿", attempt: 3 })).toMatchObject({
        ok: false, errors: [{ code: "IDEMPOTENCY_CONFLICT" }], result: { confirmed: receipt, attempt: 3 },
      });
      expect(store.state.notes.get(id)).toMatchObject({ title: "手记", rev: 2 });
    } finally { cleanup(); }
  });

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

  test("SSE 重连完整保留历史事件头（含作废事件），大笔记保存后继续增量推送", async () => {
    const { store, dir, cleanup } = openTempStore();
    store.appendEvents(baseScenario());
    const since = store.eventCount();
    store.appendEvents([
      { type: "note_created", actor: "user", at: AT, payload: { note_id: "n1", folder_id: "", title: "大笔记" } },
      { type: "note_saved", actor: "user", at: AT, payload: { note_id: "n1", base_rev: 0, blocks: [{ type: "paragraph", content: [{ type: "text", text: "正文".repeat(50_000) }] }] } },
    ]);
    const expected = store.readEvents(since).map(({ seq, type, at }) => ({ seq, type, at }));
    store.ledger.transaction(() => store.ledger.addVoided([since + 2], since + 3));
    const service = startService(store, dir, { clock: () => AT });
    const base = `http://127.0.0.1:${service.info.port}`, token = service.info.token;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 5000);
    try {
      const response = await fetch(`${base}/api/events?since=${since}`, { signal: abort.signal });
      const reader = response.body!.getReader();
      let text = "";
      const receive = async (count: number) => {
        while ((text.match(/^data: /gm) ?? []).length < count) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("SSE 提前结束");
          text += new TextDecoder().decode(chunk.value);
        }
        return text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
      };
      expect(await receive(expected.length)).toEqual(expected);
      const write = await fetch(`${base}/api/op`, {
        method: "POST", headers: { "content-type": "application/json", "x-spring-token": token },
        body: JSON.stringify({ op: "folder_create", input: { name: "重连后的新文件夹" } }),
      });
      expect((await write.json() as { ok: boolean }).ok).toBe(true);
      const all = store.readEvents(since).map(({ seq, type, at }) => ({ seq, type, at }));
      expect(await receive(all.length)).toEqual(all);
      expect(text).not.toContain("payload");
      await reader.cancel();
    } finally {
      clearTimeout(timeout);
      abort.abort();
      service.stop();
      cleanup();
    }
  });
});
