# Info Spring

个人原生知识库。你决定存什么，Agent 负责记录；新窗口沿有效记录读全文接上；复核在空闲时跑，你在评审页接受或拒绝。

- 只有一种节点：记录。Agent 只能追加事件，当前状态全部由程序从事件算出。
- 常驻一个本地服务作为唯一写者：网页、命令行、MCP 都通过它读写同一个库。
- 网页四个分区：首页、笔记、资料、评审，外加设置。
- TypeScript + Bun 实现，可打包成单个可执行文件（网页一起内嵌）。

## 安装到 Agent

把 [docs/安装提示词.md](docs/安装提示词.md) 里方框中的整段话贴进任意 Agent 的对话框，它会拉代码、编译、建库、登记 MCP。每个要接入的 Agent 贴一次。

## 目录

| 位置 | 内容 |
|---|---|
| `backend/` | 引擎（事件账本、规则校验）、常驻服务、命令行、MCP |
| `frontend/` | 网页：React + TypeScript + Vite + shadcn/ui |
| `shared/` | 前后端共用：结构定义、文字处理、版面常数 |
| `scripts/` | 构建与旧库迁移脚本 |
| `docs/安装提示词.md` | 安装流程（给 Agent 的一段话） |
| `docs/design/` | 规格文档：程序规则总表、Agent 接入（测试会校验代码与它们一致） |

## 用起来

```text
spring setup      # 建库（默认 ~/info-spring，可用 SPRING_HOME 指定）
spring web        # 拉起本地服务并打印网页地址（只在本机能打开）
spring guide      # 看某个场景怎么做
```

装好后网页、命令行、Agent 的 MCP 读写的是同一个库；Agent 写入后页面自动刷新。库目录里是只追加的事件账本，`spring backup` / `spring export` 可以把整个库导出来。

## 开发

需要 Bun 1.4.4（版本写死在 `.bun-version` 和 `package.json` 的 `engines` 里），前端另需 Node.js 22 以上。

```text
bun install
cd frontend && npm install && npm run build   # 构建网页
bun run build                                  # 打包单文件到 dist/spring
bun test                                       # 233 个测试
bun run typecheck
```

前端开发时先 `spring web` 拿到端口和口令，再在 `frontend/` 里：

```text
SPRING_PORT=<端口> VITE_SPRING_TOKEN=<口令> npm run dev
```

打开 http://localhost:5173 ，`/api` 会转给本机服务。

## 旧版

Python 版（v0.1.11）归档在 [info-spring-legacy](https://github.com/IsacBieber/info-spring-legacy)，只作对照，不作开发起点。旧库数据可用 `scripts/migrate-legacy.ts` 迁入新库。
