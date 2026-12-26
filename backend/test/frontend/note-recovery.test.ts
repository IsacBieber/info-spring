import { expect, test } from "bun:test";
import { createNoteSaver, createNoteWriter, type NoteSaveStatus } from "../../../frontend/src/lib/noteSave";
import { createNote, saveNote, trashNote } from "../../src/ops/notes";
import { searchIndexOf } from "../../src/search/engine";
import { dispatch, type DispatchResult } from "../../src/server/dispatch";
import { asUser, openTempStore } from "../support/helpers";

const draft = (text: string) => ({ title: "水文记录", blocks: [{ type: "paragraph", content: [{ type: "text", text }] }] });
type Request = Parameters<Parameters<typeof createNoteWriter>[1]>[0];

// 只在传输边界注入故障。队列、网页写入口、SQLite 账本和检索索引走生产实现。
function setup() {
  const { store, cleanup } = openTempStore();
  const user = asUser(store);
  const note = createNote(user, { title: "初始", folderId: "" });
  if (!note.ok) throw Error("新建失败");
  const index = searchIndexOf(store);
  const hits = (text: string) => index.search(store.state, "“" + text + "”").hits.map(h => h.id);
  const calls: Request[] = [];
  const confirm: Array<[number, string | undefined]> = [];
  const states: NoteSaveStatus["state"][] = [];
  const send = (input: Request) => dispatch(store, {
    op: "note_save", actor: "user", entry: "web", input, at: new Date(Date.UTC(2026, 0, 1, 0, 0, input.attempt)).toISOString(),
  });
  const transport = { deliver: async (input: Request): Promise<DispatchResult> => send(input) };
  const writer = createNoteWriter(note.id, input => {
    calls.push(input);
    return transport.deliver(input);
  }, (rev, at) => confirm.push([rev, at]));
  const saver = createNoteSaver(0, writer, s => states.push(s.state));
  const save = (text: string) => { saver.update(draft(text)); return saver.flush(); };
  return { store, cleanup, user, id: note.id, send, transport, calls, confirm, states, index, hits, save, retry: saver.flush };
}

test("提交成功但丢失回执，快照重载后原样重试拿到首次保存时间，不重复写入或重建索引", async () => {
  const f = setup();
  try {
    f.transport.deliver = async input => {
      const reply = f.send(input);
      if (input.attempt === 1) throw Error("回执丢失");
      return reply;
    };
    await f.save("芦苇浅湾");
    expect(f.states.at(-1)).toBe("error");
    expect(f.confirm).toHaveLength(0);
    f.store.snapshot();
    f.store.reload();
    expect(f.hits("芦苇浅湾")).toEqual([f.id]);
    const revision = f.index.contentRevision;
    await f.retry();
    expect(f.confirm).toEqual([[1, "2026-01-01T00:00:01.000Z"]]);
    expect(f.states.at(-1)).toBe("saved");
    expect(f.store.eventCount()).toBe(2);
    expect(f.hits("芦苇浅湾")).toEqual([f.id]);
    expect(f.index.contentRevision).toBe(revision);
    expect(f.store.verify().ok).toBe(true);
  } finally { f.cleanup(); }
});

test("丢回执后继续写，确认上一稿期间又改并切页，只提交最终草稿，未确认前不报已保存", async () => {
  const f = setup();
  try {
    const held = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    f.transport.deliver = async input => {
      const reply = f.send(input);
      if (input.attempt === 1) throw Error("写后断线");
      if (input.attempt === 2) {
        started.resolve();
        await held.promise;
      }
      return reply;
    };
    await f.save("月初水尺");
    expect(f.hits("月初水尺")).toEqual([f.id]);
    const retry = f.save("月中水尺");
    await started.promise;
    const leaving = f.save("月底水尺");
    expect(leaving).toBe(retry);
    expect(f.states).not.toContain("saved");
    held.resolve();
    await leaving;
    expect(f.calls.map(c => c.base_rev)).toEqual([0, 0, 1]);
    expect(f.calls[1]?.request_id).toBe(f.calls[0]?.request_id);
    expect(f.calls[2]?.request_id).not.toBe(f.calls[0]?.request_id);
    expect(f.confirm.map(([rev]) => rev)).toEqual([1, 2]);
    expect(f.states.filter(s => s === "saved")).toHaveLength(1);
    expect(f.states.at(-1)).toBe("saved");
    expect(f.store.eventCount()).toBe(3);
    expect(f.hits("月初水尺")).toEqual([]);
    expect(f.hits("月中水尺")).toEqual([]);
    expect(f.hits("月底水尺")).toEqual([f.id]);
  } finally { f.cleanup(); }
});

test("写前断线后提交新稿，旧请求晚到不能覆盖最新内容", async () => {
  const f = setup();
  try {
    f.transport.deliver = async input => {
      if (input.attempt === 1) throw Error("未发送");
      return f.send(input);
    };
    await f.save("旧渡口");
    await f.save("新渡口");
    expect(f.send(f.calls[0]!).ok).toBe(false);
    expect(f.states.at(-1)).toBe("saved");
    expect(f.hits("新渡口")).toEqual([f.id]);
    expect(f.hits("旧渡口")).toEqual([]);
    expect(f.store.state.notes.get(f.id)?.rev).toBe(1);
  } finally { f.cleanup(); }
});

test("旧成功回执错送给下一次重试时保持失败状态，重试仍能恢复续稿", async () => {
  const f = setup();
  try {
    let earlier: DispatchResult;
    f.transport.deliver = async input => {
      if (input.attempt === 1) {
        earlier = f.send(input);
        throw Error("回执延迟");
      }
      if (input.attempt === 2) return earlier;
      return f.send(input);
    };
    await f.save("山涧原稿");
    await f.save("溪流续稿");
    expect(f.states.at(-1)).toBe("error");
    expect(f.confirm).toHaveLength(0);
    expect(f.hits("溪流续稿")).toEqual([]);
    await f.retry();
    expect(f.states.at(-1)).toBe("saved");
    expect(f.hits("溪流续稿")).toEqual([f.id]);
    expect(f.hits("山涧原稿")).toEqual([]);
  } finally { f.cleanup(); }
});

test("重新确认和提交新稿之间另一处已修改，保留真正的版本冲突", async () => {
  const f = setup();
  try {
    f.transport.deliver = async input => {
      const reply = f.send(input);
      if (input.attempt === 1) throw Error("已写入，未确认");
      if (input.attempt === 2) saveNote(f.user, { noteId: f.id, baseRev: 1, ...draft("北侧观测站") });
      return reply;
    };
    await f.save("南侧观测站");
    await f.save("岸边新草稿");
    await f.retry();
    expect(f.calls).toHaveLength(3);
    expect(f.states.at(-1)).toBe("conflict");
    expect(f.states).not.toContain("saved");
    expect(f.hits("北侧观测站")).toEqual([f.id]);
    expect(f.hits("岸边新草稿")).toEqual([]);
    expect(f.send(f.calls[0]!).errors?.[0]?.code).toBe("STALE_READ");
  } finally { f.cleanup(); }
});

test("回收站内拒绝延迟写入，恢复后能重试，重试成功前检索不泄漏草稿", async () => {
  const f = setup();
  try {
    expect(trashNote(f.user, f.id, true).ok).toBe(true);
    await f.save("鸥群栖地");
    expect(f.store.state.notes.get(f.id)?.rev).toBe(0);
    expect(f.states.at(-1)).toBe("error");
    expect(f.hits("鸥群栖地")).toEqual([]);
    expect(trashNote(f.user, f.id, false).ok).toBe(true);
    await f.retry();
    expect(f.states.at(-1)).toBe("saved");
    expect(f.hits("鸥群栖地")).toEqual([f.id]);
  } finally { f.cleanup(); }
});
