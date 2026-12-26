import { expect, test } from "bun:test";
import { sampleEvents } from "../../../scripts/search-benchmark";
import { disableSemantic, enableSemantic } from "../../src/search/semantic";
import { startService } from "../../src/server/service";
import { openTempStore } from "../support/helpers";

test("网页和 MCP 共用检索选项，原句和编号不排队，原文可直接读，关联使用已保存的向量", async () => {
  const { store, dir, cleanup } = openTempStore();
  store.write(sampleEvents());
  const count = store.eventCount();
  const service = startService(store, dir);
  const base = "http://127.0.0.1:" + service.info.port;
  const get = async (path: string) => (await fetch(base + "/api/" + path)).json() as Promise<{
    ok: boolean;
    result: { hits: Array<{ id: string; kind: string; terms: string[] }>; strategy: string; semantic: boolean };
    errors?: Array<{ code: string }>;
  }>;
  const calls: string[][] = [];
  try {
    const off = await get("search?q=读书会纪要&mode=semantic");
    expect(off.result).toMatchObject({ semantic: false, strategy: "keyword", index: { state: "off" } });
    expect(off.result.hits[0]).toMatchObject({ id: "note1", match: "title" });
    expect(await get("source?id=s2")).toMatchObject({
      ok: true, result: { id: "s2", locator: "图书借阅告示", text: "逾期未还将暂停借阅资格，归还后自动恢复。" },
    });
    for (const path of ["source?id=wrong", "notes/related?note_id=wrong"]) {
      expect((await get(path)).errors?.[0]?.code).toBe("NOT_FOUND");
    }
    const model = enableSemantic(store, dir, { model: "test", createEncoder: () => ({
      ready: Promise.resolve(), closed: false,
      async encode(texts) {
        calls.push(texts);
        return texts.map(text => /读书会纪要|手冲配方|选中咖啡/u.test(text) ? new Float32Array([1, 0]) : new Float32Array([0, 1]));
      },
      close() {},
    }) });
    if (!model) throw Error("没有测试编码器");
    await model.start();
    for (let i = 0; i < 100 && model.snapshot().pending; i++) await Promise.resolve();
    expect(model.snapshot().pending).toBe(0);
    calls.length = 0;
    for (const path of ["search?q=对照&kind=x", "search?q=对照&mode=x", "search?q=对照&limit=101", "search?q=对照&limit=0", "search?q=%20"]) {
      expect((await get(path)).errors?.[0]?.code).toBe("FORMAT_INVALID");
    }
    for (const query of ["手冲&mode=keyword", "BT403", "%22关键词%22", "“网络失败”&mode=semantic"]) {
      expect((await get("search?q=" + query)).result).toMatchObject({ strategy: "keyword", semantic: false });
    }
    const related = await get("notes/related?note_id=note1");
    expect(related.result.semantic).toBe(true);
    expect(related.result.hits.map(h => h.id)).toContain("note3");
    expect(related.result.hits.map(h => h.id)).not.toContain("note1");
    expect(calls).toHaveLength(0);
    const meaning = await get("search?q=选中咖啡&kind=note&mode=semantic&limit=1");
    expect(meaning.result.hits).toHaveLength(1);
    expect(meaning.result).toMatchObject({ strategy: "semantic", semantic: true });
    expect(meaning.result.hits[0]?.kind).toBe("note");
    expect(meaning.result.hits[0]?.terms).toBeDefined();
    expect(calls).toHaveLength(1);
    const rpc = await (await fetch(base + "/rpc", {
      method: "POST", headers: { "x-spring-token": service.info.token, "content-type": "application/json" },
      body: JSON.stringify({ actor: "agent:test", op: "search", input: { query: "借阅资格", mode: "keyword", kind: "source", limit: 1 } }),
    })).json() as { ok: boolean; result: { hits: Array<{ terms?: string[] }> } };
    expect(rpc).toMatchObject({ ok: true, result: { strategy: "keyword", hits: [{ kind: "source", id: "s2" }] } });
    expect(rpc.result.hits[0]?.terms).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(store.eventCount()).toBe(count);
  } finally {
    service.stop();
    disableSemantic(store);
    cleanup();
  }
});
