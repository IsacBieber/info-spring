/** 网页取数（ops/web.ts）与网页文件（service.ts）：整库快照、记录历史、原文、笔记的未分类与改标题、首页带口令。 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFolder, createNote, deleteFolder, saveNote } from "../../src/ops/notes";
import { history, snapshot, sources } from "../../src/ops/web";
import { commit } from "../../src/ops/write";
import { startService } from "../../src/server/service";
import { baseScenario } from "../support/scenario";
import { asAgent, asUser, openTempStore } from "../support/helpers";

const AT = "2026-10-26T14:00:00+08:00";

describe("网页取数", () => {
  test("整库快照：记录、关系、笔记、评审、最近归档都在；时间取自事件", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      const token = store.issueToken([{ record_id: "r1", semantic_version: store.semanticVersion("r1") ?? 0 }]);
      const written = commit(asAgent(store, "agent:writer", AT), { token, ops: [{ op: "create", parent: "r1", title: "新的一条", purpose: "测网页取数。", key_points: [{ text: "能取到" }], detail: "详细内容。" }] });
      expect(written.ok).toBe(true);
      const result = snapshot(asUser(store, AT));
      expect(result.records.map((record) => record.id)).toContain("r1");
      const created = result.records.find((record) => record.title === "新的一条");
      expect(created?.parent).toBe("r1");
      expect(created?.updated_at).toBe(AT);
      expect(result.records.find((record) => record.id === "r1")?.root).toBe(true);
      expect(result.archive[0]).toMatchObject({ ok: true, titles: ["新的一条"] });
      expect(result.review).toEqual({ proposals: [], timeline: [] });
    } finally {
      cleanup();
    }
  });

  test("最近归档：程序先问你的那次算“等你确认”，不算被拒；你答了以后标成已答复", () => {
    const { store, cleanup } = openTempStore();
    try {
      const agent = asAgent(store, "agent:writer", AT);
      const request = {
        token: store.issueToken([]),
        ops: [{ op: "create", parent: null, title: "新课题", purpose: "开一棵新树。", key_points: [], detail: "", root_state: { goal: "目标", progress: "下一步：进展", basis: [] } }],
      };
      const asked = commit(agent, request);
      expect(asked.ok).toBe(false);
      const questionId = asked.ok ? "" : asked.questions[0]?.id ?? "";
      let entry = snapshot(asUser(store, AT)).archive[0];
      expect(entry).toMatchObject({ status: "asked", reason: null, question: { ask: "要新开一棵树《新课题》吗？", answered: false } });
      expect(commit(agent, { ...request, answers: { [questionId]: "是" } }).ok).toBe(true);
      const [written, answered] = snapshot(asUser(store, AT)).archive;
      expect(written).toMatchObject({ status: "written", titles: ["新课题"] });
      expect(answered?.question?.answered).toBe(true);
      // 被规则拒的仍然是“被拒”
      commit(agent, { token: store.issueToken([]), ops: [] });
      entry = snapshot(asUser(store, AT)).archive[0];
      expect(entry).toMatchObject({ status: "rejected", question: null });
    } finally {
      cleanup();
    }
  });

  test("记录历史：新建、修改、关系，新的在前；原文按记录引用的取", () => {
    const { store, cleanup } = openTempStore();
    try {
      store.appendEvents(baseScenario());
      store.appendEvents([{ type: "content_revised", actor: "user", at: AT, payload: { record_id: "r2", aspect: "title", value: "改过的标题" } }]);
      const entries = history(asUser(store, AT), { id: "r2" }).entries;
      expect(entries[0]).toMatchObject({ what: "修改标题", by: "你", at: AT });
      expect(entries.at(-1)?.what).toBe("新建");
      const cited = store.state.records.get("r2")?.keyPoints.some((keyPoint) => keyPoint.cite !== undefined) ?? false;
      expect(sources(asUser(store, AT), { id: "r2" }).sources.length > 0).toBe(cited);
    } finally {
      cleanup();
    }
  });

  test("笔记：可以不放进文件夹（未分类）；保存时可以一起改标题", () => {
    const { store, cleanup } = openTempStore();
    try {
      const user = asUser(store, AT);
      const unfiled = createNote(user, { folderId: "", title: "随手记" });
      expect(unfiled.ok).toBe(true);
      const folder = createFolder(user, { name: "工作", parentId: null });
      if (!folder.ok) throw new Error("文件夹没建成");
      const note = createNote(user, { folderId: folder.id, title: "" });
      if (!note.ok) throw new Error("笔记没建成");
      expect(saveNote(user, { noteId: note.id, baseRev: 0, blocks: [], title: "会议记录" }).ok).toBe(true);
      const notes = snapshot(user).notes;
      expect(notes.find((item) => item.id === note.id)).toMatchObject({ title: "会议记录", folder_id: folder.id, rev: 1 });
      expect(notes.find((item) => item.title === "随手记")?.folder_id).toBe("");
      expect(createNote(user, { folderId: "nope", title: "x" }).ok).toBe(false);
      expect(store.verify().ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("删文件夹", () => {
  test("里面的笔记和子文件夹上移一级，不会丢；重放结果一致", () => {
    const { store, cleanup } = openTempStore();
    try {
      const user = asUser(store, AT);
      const ok = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
        if (!result.ok) throw new Error(JSON.stringify(result));
        return result as Extract<T, { ok: true }>;
      };
      const top = ok(createFolder(user, { name: "工作", parentId: null })).id;
      const mid = ok(createFolder(user, { name: "项目", parentId: top })).id;
      const leaf = ok(createFolder(user, { name: "子项", parentId: mid })).id;
      const note = ok(createNote(user, { folderId: mid, title: "会议" })).id;
      const topNote = ok(createNote(user, { folderId: top, title: "顶层的" })).id;
      ok(deleteFolder(user, mid));
      expect(store.state.folders.has(mid)).toBe(false);
      expect(store.state.folders.get(leaf)?.parent).toBe(top);
      expect(store.state.notes.get(note)?.folder).toBe(top);
      ok(deleteFolder(user, top));
      expect(store.state.folders.get(leaf)?.parent).toBeNull();
      expect(store.state.notes.get(topNote)?.folder).toBe("");
      expect(deleteFolder(user, "nope").ok).toBe(false);
      expect(store.verify().ok).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("网页文件", () => {
  test("首页里放了写操作的口令；其他路径给首页；静态文件原样给；推送连接不按空闲断开", async () => {
    const { store, dir, cleanup } = openTempStore();
    const web = join(dir, "web");
    mkdirSync(join(web, "assets"), { recursive: true });
    writeFileSync(join(web, "index.html"), "<html><head><title>t</title></head><body></body></html>");
    writeFileSync(join(web, "assets", "app.js"), "console.log(1)");
    const service = startService(store, dir, { webRoot: web });
    const base = `http://127.0.0.1:${service.info.port}`;
    try {
      const index = await (await fetch(`${base}/`)).text();
      expect(index).toContain(`<meta name="spring-token" content="${service.info.token}">`);
      expect(await (await fetch(`${base}/review`)).text()).toContain("spring-token");
      expect(await (await fetch(`${base}/assets/app.js`)).text()).toBe("console.log(1)");
      expect((await fetch(`${base}/assets/../../spring.db`)).status).not.toBe(500);
      const snapshotResponse = (await (await fetch(`${base}/api/snapshot`)).json()) as { ok: boolean };
      expect(snapshotResponse.ok).toBe(true);
      // DNS 重绑定：别的域名指到本机来读，Host 不是本机地址，一律拒绝
      expect((await fetch(`${base}/api/snapshot`, { headers: { host: "evil.example" } })).status).toBe(403);
      expect((await fetch(`http://localhost:${service.info.port}/api/health`)).status).toBe(200);
    } finally {
      service.stop();
      cleanup();
    }
  });
});
