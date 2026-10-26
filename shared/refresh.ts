/** 合并同时到来的刷新；读取过程中又收到变化时，完成后再读一次，避免旧响应覆盖新数据。 */
export function coalesceRefresh(read: () => Promise<void>): () => Promise<void> {
  let active: Promise<void> | undefined;
  let requested = false;
  return () => {
    requested = true;
    active ??= Promise.resolve().then(async () => {
      try {
        while (requested) {
          requested = false;
          await read();
        }
      } finally {
        active = undefined;
      }
    });
    return active;
  };
}
