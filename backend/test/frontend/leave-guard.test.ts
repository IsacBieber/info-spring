import { expect, test } from "bun:test";
import { createLeaveGuard } from "../../../frontend/src/lib/leaveState";

function page() {
  const target = new EventTarget();
  let pending = false;
  const changes: boolean[] = [];
  const protect = createLeaveGuard(target, active => {
    pending = active;
    changes.push(active);
  });
  const check = (blocked: boolean, dirty = blocked) => {
    const event = new Event("beforeunload", { cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(blocked);
    expect(pending).toBe(dirty);
  };
  return { protect, check, changes };
}

test("同页草稿、写请求和评审分别完成，最后一份解除后才允许直接离开", () => {
  const { protect, check, changes } = page();
  check(false);
  const first = protect("note");
  const request = protect("note");
  const second = protect("note");
  check(true);
  request();
  request(); // 迟到的重复清理不能解除其他草稿
  second();
  check(true);
  const review = protect("review");
  first();
  check(true, false);
  const retry = protect("note");
  review();
  check(true);
  retry();
  check(false);
  const again = protect("note");
  first();
  check(true);
  again();
  check(false);
  expect(changes).toEqual([true, false, true, false, true, false]);
});

test("相同笔记在其他窗口完成保存，不能清除本页的离开提醒", () => {
  const a = page();
  const b = page();
  const draft = a.protect("note");
  const saving = b.protect("note");
  saving();
  a.check(true);
  b.check(false);
  draft();
  a.check(false);
});
