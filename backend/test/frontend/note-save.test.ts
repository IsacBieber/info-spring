import { expect, test } from "bun:test";
import { createNoteSaver, type NoteSaveStatus } from "../../../frontend/src/lib/noteSave";
import { createNote, saveNote } from "../../src/ops/notes";
import { dispatch } from "../../src/server/dispatch";
import { asUser, openTempStore } from "../support/helpers";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("保存过程中继续输入：只串行保存最新草稿，每次成功才增加版本", async () => {
  const first = deferred<{ ok: boolean }>();
  const calls: Array<[number, string]> = [];
  const statuses: NoteSaveStatus[] = [];
  const saver = createNoteSaver(3, async (revision, draft) => {
    calls.push([revision, draft.title]);
    return calls.length === 1 ? await first.promise : { ok: true };
  }, (status) => statuses.push(status));
  saver.update({ title: "第一版", blocks: [] });
  const saving = saver.flush();
  await Promise.resolve();
  saver.update({ title: "中途修改", blocks: [] });
  saver.update({ title: "最新修改", blocks: [] });
  expect(saver.flush()).toBe(saving);
  expect(calls).toEqual([[3, "第一版"]]);
  first.resolve({ ok: true });
  await saving;
  expect(calls).toEqual([[3, "第一版"], [4, "最新修改"]]);
  expect(statuses.at(-1)?.state).toBe("saved");
});

test("网络失败保留保存期间更新的草稿；重试仍用原版本，抛错也能重试", async () => {
  const first = deferred<{ ok: boolean; errors: { code: string; reason: string }[] }>();
  const calls: Array<[number, string]> = [];
  const statuses: NoteSaveStatus[] = [];
  const saver = createNoteSaver(0, async (revision, draft) => {
    calls.push([revision, draft.title]);
    if (calls.length === 1) return await first.promise;
    if (calls.length === 2) throw new Error("连接断开");
    return { ok: true };
  }, (status) => statuses.push(status));
  saver.update({ title: "最初草稿", blocks: [] });
  const saving = saver.flush();
  await Promise.resolve();
  saver.update({ title: "离线时的修改", blocks: [{ type: "paragraph" }] });
  first.resolve({ ok: false, errors: [{ code: "NETWORK", reason: "断网" }] });
  await saving;
  expect(statuses.at(-1)?.state).toBe("error");
  await saver.flush();
  expect(statuses.at(-1)?.state).toBe("error");
  await saver.flush();
  expect(calls).toEqual([[0, "最初草稿"], [0, "离线时的修改"], [0, "离线时的修改"]]);
  expect(statuses.at(-1)?.state).toBe("saved");
});

test("真实保存接口：冲突后再次编辑或离开页面都不能覆盖另一处的内容", async () => {
  const { store, cleanup } = openTempStore();
  try {
    const user = asUser(store);
    const created = createNote(user, { folderId: "", title: "笔记" });
    if (!created.ok) throw new Error("创建失败");
    const statuses: NoteSaveStatus[] = [];
    let calls = 0;
    const saver = createNoteSaver(0, async (revision, draft) => {
      calls += 1;
      return dispatch(store, { op: "note_save", actor: "user", entry: "web", at: user.at,
        input: { note_id: created.id, base_rev: revision, title: draft.title, blocks: draft.blocks } });
    }, (status) => statuses.push(status));
    expect(saveNote(user, { noteId: created.id, baseRev: 0, title: "另一处的修改", blocks: [] }).ok).toBe(true);
    saver.update({ title: "本页的草稿", blocks: [] });
    await saver.flush();
    expect(statuses.at(-1)?.state).toBe("conflict");
    saver.update({ title: "冲突后继续输入", blocks: [] });
    await saver.flush();
    expect(calls).toBe(1);
    expect(store.state.notes.get(created.id)?.title).toBe("另一处的修改");
    expect(store.state.notes.get(created.id)?.rev).toBe(1);
  } finally {
    cleanup();
  }
});

test("服务已经保存但响应丢失：重试遵守版本冲突，不重复写入", async () => {
  const { store, cleanup } = openTempStore();
  try {
    const user = asUser(store);
    const created = createNote(user, { folderId: "", title: "笔记" });
    if (!created.ok) throw new Error("创建失败");
    let calls = 0;
    const statuses: NoteSaveStatus[] = [];
    const saver = createNoteSaver(0, async (revision, draft) => {
      const result = dispatch(store, { op: "note_save", actor: "user", entry: "web", at: user.at,
        input: { note_id: created.id, base_rev: revision, title: draft.title, blocks: draft.blocks } });
      calls += 1;
      return calls === 1 ? { ok: false, errors: [{ code: "NETWORK", reason: "响应丢失" }] } : result;
    }, (status) => statuses.push(status));
    saver.update({ title: "已送达的内容", blocks: [] });
    await saver.flush();
    expect(statuses.at(-1)?.state).toBe("error");
    await saver.flush();
    expect(statuses.at(-1)?.state).toBe("conflict");
    expect(store.state.notes.get(created.id)?.rev).toBe(1);
    expect(store.verify().ok).toBe(true);
  } finally {
    cleanup();
  }
});
