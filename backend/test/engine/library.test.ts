/**
 * 账本与内存状态（T-10 至 T-13 的新引擎版）：只追加、写入原子、重放确定、快照恢复一致、自检能发现并定位、v1 库升级。
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewEvent } from "../../../shared/schema/events";
import { Library } from "../../src/engine/library";
import { advancedScenario, baseScenario } from "../support/scenario";
import { generate } from "../support/generator";

function tempDir(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "spring-lib-"));
  return {
    path: join(dir, "spring.db"),
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows 上刚关掉的库文件可能还被占着一会儿；临时目录留着无妨
      }
    },
  };
}

function withLibrary<T>(body: (library: Library, path: string) => T, options = {}): T {
  const { path, cleanup } = tempDir();
  const library = Library.open(path, options);
  try {
    return body(library, path);
  } finally {
    try {
      library.close();
    } catch {
      // 测试里可能已经关过
    }
    cleanup();
  }
}

describe("T-10 只追加", () => {
  test("新编号跳过当前记录和作废事件用过的编号", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      expect(library.nextRecordId()).toBe("r4");
      const record = baseScenario().find((event) => event.type === "record_created");
      if (record?.type !== "record_created") throw new Error("没有记录");
      library.appendEvents([{ ...record, payload: { ...record.payload, record_id: "r5" } }]);
      const seq = library.state.seq;
      library.ledger.addVoided([seq], seq);
      library.reload(seq);
      expect(library.state.records.has("r5")).toBe(false);
      expect(library.nextRecordId()).toBe("r6");
    });
  });

  test("事件、原文、作废、调用、读写集、回执都不许改、不许删", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      library.ledger.addVoided([1], 2);
      library.ledger.recordCall({ call_id: "c1", at: "t", entry: "cli", op: "commit", ok: true, code: null, question_id: null, fingerprint: null, attempts: 1 });
      library.ledger.saveRwset(1, ["r1"], ["r1"]);
      library.ledger.saveResponse("req", "fp", {}, 1);
      for (const sql of [
        "UPDATE events SET actor = 'x'", "DELETE FROM events", "UPDATE sources SET text = 'x'", "DELETE FROM sources",
        "UPDATE voided SET voided_by = 9", "DELETE FROM voided", "UPDATE calls SET ok = 0", "DELETE FROM calls",
        "UPDATE rwsets SET reads = '[]'", "DELETE FROM rwsets", "UPDATE responses SET result = ''", "DELETE FROM responses",
      ]) {
        expect(() => library.db.exec(sql)).toThrow("只追加");
      }
    });
  });
});

describe("T-11 写入原子", () => {
  for (const step of ["append", "apply"] as const) {
    test(`${step} 之后出错：磁盘和内存都回到写入前`, () => {
      withLibrary((library) => {
        library.appendEvents(baseScenario());
        const before = { seq: library.eventCount(), digest: JSON.stringify(library.digest()) };
        expect(() => library.appendEvents(advancedScenario(), { failAfter: step })).toThrow("注入的失败");
        expect({ seq: library.eventCount(), digest: JSON.stringify(library.digest()) }).toEqual(before);
        expect(library.readSources().length).toBe(1);
      });
    });
  }

  test("附带写入失败时事件也不写", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      const before = library.eventCount();
      expect(() =>
        library.write(advancedScenario(), {
          extra: () => {
            throw new Error("附带写入失败");
          },
        }),
      ).toThrow("附带写入失败");
      expect(library.eventCount()).toBe(before);
      expect(library.verify().ok).toBe(true);
    });
  });
});

describe("T-12 / T-13 重放、快照与自检", () => {
  test("连续修订命中同一条记录取最大序号，关系变化前结清，重放结束也不漏标", () => {
    withLibrary((library) => {
      const actor = "agent:test", at = "2026-10-26T02:10:00Z";
      const revise = (id: string): NewEvent => ({
        type: "content_revised", actor, at, payload: { record_id: id, aspect: "detail", value: "修订正文" },
      });
      const support = (from: string, to: string): NewEvent => ({
        type: "relation_added", actor, at, payload: { relation_id: from + to, type: "支持", from, to, reason: "对照" },
      });
      library.appendEvents([...baseScenario(), support("r2", "r1"), support("r3", "r1")]);
      library.snapshot();
      const seqs = library.appendEvents([revise("r2"), revise("r3"), revise("r2")]);
      expect(library.state.records.get("r1")?.lastChecked).toBe(seqs[2]);
      expect(library.verify().ok).toBe(true);
      library.appendEvents([support("r2", "r3"), revise("r3")]);
      expect(library.state.records.get("r3")?.lastChecked).toBe(0);
      const expected = library.digest();
      library.reload();
      expect(library.digest()).toEqual(expected);
      expect(library.verify().ok).toBe(true);
    });
  });

  test("快照后还有事件：恢复最新文字索引，之后写入和失败回滚仍保持一致", () => {
    const { path, cleanup } = tempDir();
    const first = Library.open(path, { snapshotEvery: Number.MAX_SAFE_INTEGER });
    const indexes = (library: Library) => ({ titles: library.state.titles.entries(), abbreviations: library.state.abbreviations.entries(), search: library.state.search.entries() });
    try {
      first.appendEvents(baseScenario());
      first.snapshot();
      first.appendEvents(advancedScenario());
      const expected = indexes(first);
      const seq = first.state.seq;
      // 模拟进程退出前没存新快照，磁盘已有快照之后的事件。
      first.ledger.close();
      const restored = Library.open(path);
      try {
        expect(restored.state.seq).toBe(seq);
        expect(restored.state.textIndexed).toBe(true);
        expect(indexes(restored)).toEqual(expected);
        const revision: NewEvent = { type: "content_revised", actor: "agent:test", at: "2026-10-26T00:00:00Z", payload: { record_id: "r2", aspect: "detail", value: "CPU（中央处理器）的恢复后正文。" } };
        restored.appendEvents([revision]);
        expect([...restored.state.abbreviations.get("CPU")]).toEqual(["r2"]);
        const beforeFailure = indexes(restored);
        expect(() => restored.appendEvents([{ ...revision, payload: { ...revision.payload, value: "失败的正文。" } }], { failAfter: "apply" })).toThrow("注入的失败");
        expect(indexes(restored)).toEqual(beforeFailure);
        expect(restored.verify().ok).toBe(true);
      } finally {
        restored.close();
      }
    } finally {
      cleanup();
    }
  });

  test("重放游标按序号范围读取；提前结束后还能再次读取和追加", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      expect([...library.ledger.iterateEvents(1, 3)]).toEqual(library.ledger.readEvents(1, 3));
      for (const event of library.ledger.iterateEvents()) {
        expect(event.seq).toBe(1);
        break;
      }
      library.appendEvents(advancedScenario());
      expect([...library.ledger.iterateEvents()]).toEqual(library.readEvents());
    });
  });

  test("同一批事件，关掉重开（走快照）与从头重放的摘要相同", () => {
    const { path, cleanup } = tempDir();
    try {
      const events: NewEvent[] = generate(7, 400).events;
      const first = Library.open(path, { snapshotEvery: 50 });
      for (let index = 0; index < events.length; index += 37) first.appendEvents(events.slice(index, index + 37));
      const digest = JSON.stringify(first.digest());
      expect(first.verify().ok).toBe(true);
      first.close();
      const second = Library.open(path, { snapshotEvery: 50 });
      expect(JSON.stringify(second.digest())).toBe(digest);
      expect(second.verifySnapshot().ok).toBe(true);
      second.close();
    } finally {
      cleanup();
    }
  });

  test("内存被改坏：自检发现，并定位到那张表", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      const record = library.state.records.get("r2");
      if (record === undefined) throw new Error("没有 r2");
      record.title = "被悄悄改坏的标题";
      const report = library.verify();
      expect(report.ok).toBe(false);
      expect(report.mismatches.map((item) => item.table)).toEqual(["d_p1_records"]);
      expect(report.mismatches[0]?.buckets.length).toBe(1);
    });
  });

  test("内存父指针被改成环：自检报告不一致，仍能从账本恢复", () => {
    withLibrary((library) => {
      library.appendEvents(baseScenario());
      const root = library.state.records.get("r1");
      if (root === undefined) throw new Error("没有 r1");
      root.parent = "r2";
      expect(library.verify().ok).toBe(false);
      library.reload();
      expect(library.verify().ok).toBe(true);
    });
  });

  test("作废事件后从作废点前的快照重算：等于去掉那些事件从头重放", () => {
    withLibrary((library) => {
      const events = generate(3, 300).events;
      library.appendEvents(events.slice(0, 150));
      library.appendEvents(events.slice(150));
      library.atomically(() => {
        library.ledger.addVoided([250, 251], library.eventCount());
        library.reload(250);
      });
      expect(library.verify().ok).toBe(true);
    }, { snapshotEvery: 100 });
  });
});

describe("v1 库升级", () => {
  test("旧版库（派生值存成表）打开后派生表被丢掉，状态从事件重算，与直接写进新库的一样", () => {
    const { path, cleanup } = tempDir();
    try {
      // 造一个旧版库：事件照常写，再补上旧版存派生值的表、把版本号改回 2
      const old = Library.open(path);
      old.appendEvents([...baseScenario(), ...advancedScenario()]);
      old.db.exec("CREATE TABLE d_p1_records (record_id TEXT PRIMARY KEY, title TEXT); INSERT INTO d_p1_records VALUES ('r1', '旧派生值')");
      old.db.exec("CREATE TABLE d_hash (name TEXT PRIMARY KEY); DELETE FROM snapshots");
      old.db.exec("UPDATE kv SET value = '2' WHERE key = 'schema_version'");
      old.close();
      const upgraded = Library.open(path);
      const tables = (upgraded.db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
      expect(tables.filter((name) => name.startsWith("d_"))).toEqual([]);
      const digest = JSON.stringify(upgraded.digest());
      upgraded.close();
      withLibrary((fresh) => {
        fresh.appendEvents([...baseScenario(), ...advancedScenario()]);
        expect(JSON.stringify(fresh.digest())).toBe(digest);
      });
    } finally {
      cleanup();
    }
  });
});
