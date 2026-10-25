#!/usr/bin/env bun
/**
 * spring 命令入口（M12；实现方案第 6、12 节）。
 *
 *   spring setup | serve | web | mcp | guide <场景> | check [--full]
 *   spring backup [路径] | export [路径]
 *   spring <操作> '<JSON 请求>'     与 MCP 工具一一对应（T-74）
 *
 * 打包：`bun build --compile backend/src/cli/spring.ts --outfile dist/spring`。
 * 静态前端：见 web/server.ts（开发期读 frontend/dist，打包内嵌在 M12 收尾做）。
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SCENE_TEXT, SCENES } from "../mcp/server";
import { startMcpServer } from "../mcp/stdio";
import { backup, exportAll, verify } from "../selfcheck/check";
import { ensureService, runCli } from "../service/service";
import { Store } from "../store/store";
import { WebServer } from "../web/server";

export function libraryHome(env: NodeJS.ProcessEnv = process.env): string {
  return env["SPRING_HOME"] ?? join(homedir(), "info-spring");
}

function openStore(): Store {
  const home = libraryHome();
  mkdirSync(home, { recursive: true });
  return Store.open(join(home, "spring.db"));
}

function emit(value: unknown): void {
  console.log(JSON.stringify(value));
}

export function main(argv: readonly string[]): void {
  const command = argv[0] ?? "";
  const home = libraryHome();
  mkdirSync(home, { recursive: true });
  switch (command) {
    case "setup": {
      const store = openStore();
      emit({ ok: true, home, events: store.eventCount() });
      store.close();
      return;
    }
    case "serve": {
      const store = openStore();
      const service = ensureService(store, home);
      emit({ ok: true, ...service.info, started: service.started });
      return;
    }
    case "web": {
      const store = openStore();
      const service = ensureService(store, home);
      const web = new WebServer(store, home);
      const info = web.start();
      emit({ ok: true, url: `http://127.0.0.1:${info.port}`, token: service.info.token });
      return;
    }
    case "guide": {
      const scene = (argv[1] ?? "开始") as (typeof SCENES)[number];
      emit({ ok: true, scene, text: SCENE_TEXT[scene] ?? "" });
      return;
    }
    case "check": {
      const store = openStore();
      emit(verify(store));
      store.close();
      return;
    }
    case "backup": {
      const store = openStore();
      const destination = argv[1] ?? join(home, "backup.db");
      backup(store, destination);
      emit({ ok: true, path: destination });
      store.close();
      return;
    }
    case "export": {
      const store = openStore();
      const destination = argv[1] ?? join(home, "export.json");
      exportAll(store, destination);
      emit({ ok: true, path: destination });
      store.close();
      return;
    }
    case "mcp": {
      const store = openStore();
      void startMcpServer(store);
      return;
    }
    default: {
      const store = openStore();
      const payload = argv[1] ?? "{}";
      const result = runCli(store, [command, payload]);
      emit(result);
      store.close();
    }
  }
}

if (import.meta.main) {
  main(process.argv.slice(2));
}
