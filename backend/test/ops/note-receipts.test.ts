import { expect, test } from "bun:test";
import { createNote, saveNote, trashNote } from "../../src/ops/notes";
import { search } from "../../src/ops/read";
import { dispatch } from "../../src/server/dispatch";
import { asUser, openTempStore } from "../support/helpers";

const blocks = [{ type: "paragraph", content: [{ type: "text", text: "白桦林样地编号" }] }];

test("带初始正文的新建回执可重放，手动改过的内容不被模板覆盖，同名新建仍独立", () => {
  const { store, cleanup } = openTempStore();
  try {
    const ctx = asUser(store);
    const input = { folderId: "", title: "样地调查", blocks, requestId: "template" };
    const first = createNote(ctx, input);
    if (!first.ok) throw Error("新建失败");
    expect(first).toMatchObject({ rev: 1, saved_at: ctx.at, request_id: "template" });
    expect(store.readEvents().map(e => e.type)).toEqual(["note_created", "note_saved"]);
    expect(search(ctx, { query: "“白桦林样地编号”" }).hits[0]?.id).toBe(first.id);
    expect(saveNote(ctx, { noteId: first.id, baseRev: 1, title: "实地补记", blocks: [] }).ok).toBe(true);
    store.reload();
    expect(createNote(ctx, structuredClone(input))).toEqual(first);
    expect(store.eventCount()).toBe(3);
    expect(store.state.notes.get(first.id)).toMatchObject({ title: "实地补记", blocks: [], rev: 2 });
    expect(search(ctx, { query: "“白桦林样地编号”" }).hits).toEqual([]);
    expect(createNote(ctx, { ...input, blocks: [] })).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });
    expect(createNote(ctx, { ...input, requestId: "another" }).ok).toBe(true);
    expect(store.state.notes.size).toBe(2);
    expect(trashNote(ctx, first.id, true).ok).toBe(true);
    expect(createNote(ctx, input)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(store.state.notes.size).toBe(2);
    expect(store.verify().ok).toBe(true);
  } finally { cleanup(); }
});

test("写回执出错时新建、正文、回执一起回滚，原请求可安全重试", () => {
  const { store, cleanup } = openTempStore();
  try {
    const ctx = asUser(store);
    const input = { folderId: "", title: "测试模板", blocks, requestId: "recovered" };
    store.db.exec("CREATE TEMP TRIGGER fail_receipt AFTER INSERT ON responses BEGIN SELECT RAISE(ABORT, 'fixture'); END;");
    expect(() => createNote(ctx, input)).toThrow("fixture");
    expect(store.state.notes.size).toBe(0);
    expect(store.eventCount()).toBe(0);
    expect(search(ctx, { query: "“白桦林样地编号”" }).hits).toEqual([]);
    store.db.exec("DROP TRIGGER fail_receipt");
    const first = createNote(ctx, input);
    expect(first).toMatchObject({ ok: true, rev: 1 });
    expect(createNote(ctx, input)).toEqual(first);
    expect(store.eventCount()).toBe(2);
    expect(store.state.notes.size).toBe(1);
    expect(store.db.query("SELECT result FROM responses").all()).toEqual([{ result: JSON.stringify(first) }]);
    expect(store.verify().ok).toBe(true);
  } finally { cleanup(); }
});

test("回执不能跨笔记、基准版本或写入者复用，编号缺失时保留旧的冲突语义", () => {
  const { store, cleanup } = openTempStore();
  try {
    const ctx = asUser(store);
    const a = createNote(ctx, { folderId: "", title: "甲" });
    const b = createNote(ctx, { folderId: "", title: "乙" });
    if (!a.ok || !b.ok) throw Error("新建失败");
    const input = { noteId: a.id, baseRev: 0, blocks, requestId: "editor_a" };
    expect(saveNote(ctx, { ...input, requestId: "" }).ok).toBe(false);
    expect(saveNote(ctx, input).ok).toBe(true);
    for (const other of [{ noteId: b.id }, { baseRev: 1 }, { requestId: "editor_b" }, { requestId: undefined }]) {
      const reply = saveNote(ctx, { ...input, ...other });
      expect(reply.ok).toBe(false);
      expect(reply).not.toHaveProperty("confirmed");
    }
    expect(dispatch(store, { actor: "agent:test", entry: "mcp", at: ctx.at, op: "note_save",
      input: { note_id: a.id, base_rev: 0, blocks, request_id: input.requestId } }).ok).toBe(false);
    expect(store.eventCount()).toBe(3);
  } finally { cleanup(); }
});
