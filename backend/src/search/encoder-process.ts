/** 编码子进程的逐行 JSON 通信；原生模型留在子进程里。 */
interface Pending {
  count: number;
  resolve: (vectors: Float32Array[]) => void;
  reject: (error: Error) => void;
}

export interface Encoder {
  readonly ready: Promise<void>;
  readonly closed: boolean;
  encode(texts: string[]): Promise<Float32Array[]>;
  close(): void;
}

export class EncoderProcess implements Encoder {
  private readonly child: ReturnType<typeof Bun.spawn>;
  private readonly waiting = new Map<number, Pending>();
  private nextId = 1;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  readonly ready: Promise<void>;
  closed = false;

  constructor(bun: string, script: string, env: Record<string, string>) {
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.child = Bun.spawn([bun, script], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
      // 常驻服务没有控制台；Windows 上编码子进程也应隐藏运行。
      windowsHide: true,
      env: { ...process.env, ...env },
    });
    void this.readLines().catch((error: unknown) => {
      this.fail(error instanceof Error ? error : new Error(String(error)));
      this.close();
    });
    void this.child.exited.then((code) => this.fail(new Error(`编码子进程退出了（${code}）`)));
  }

  private fail(error: Error): void {
    this.closed = true;
    this.readyReject?.(error);
    this.readyResolve = this.readyReject = null;
    for (const pending of this.waiting.values()) pending.reject(error);
    this.waiting.clear();
  }

  private async readLines(): Promise<void> {
    const stdout = this.child.stdout;
    if (!(stdout instanceof ReadableStream)) return;
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of stdout) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        if (line.startsWith("{")) this.onMessage(line);
      }
    }
  }

  private onMessage(line: string): void {
    let message: { ready?: boolean; fatal?: string; id?: number; vectors?: string[]; error?: string };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return; // 推理库自己打的日志
    }
    if (message.ready === true) {
      this.readyResolve?.();
      this.readyResolve = this.readyReject = null;
      return;
    }
    if (message.fatal !== undefined) {
      this.fail(new Error(message.fatal));
      this.close();
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.waiting.get(message.id);
    if (pending === undefined) return;
    this.waiting.delete(message.id);
    try {
      if (message.error !== undefined) throw new Error(message.error);
      if (!Array.isArray(message.vectors) || message.vectors.length !== pending.count) throw new Error("编码返回的向量数量不对");
      const vectors = message.vectors.map((encoded) => {
        const bytes = Buffer.from(encoded, "base64");
        if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) throw new Error("编码返回的向量格式不对");
        return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      });
      pending.resolve(vectors);
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  encode(texts: string[]): Promise<Float32Array[]> {
    const stdin = this.child.stdin;
    if (this.closed || stdin === undefined || typeof stdin === "number") return Promise.reject(new Error("编码子进程已退出"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { count: texts.length, resolve, reject });
      const failed = (error: unknown): void => {
        this.waiting.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      };
      try {
        stdin.write(`${JSON.stringify({ id, texts })}\n`);
        void Promise.resolve(stdin.flush()).catch(failed);
      } catch (error) {
        failed(error);
      }
    });
  }

  close(): void {
    this.fail(new Error("编码子进程已关闭"));
    try {
      const stdin = this.child.stdin;
      if (stdin !== undefined && typeof stdin !== "number") stdin.end();
    } catch {
      // 管道可能已关；仍要结束进程。
    }
    try { this.child.kill(); } catch { /* 已经退了 */ }
  }
}
