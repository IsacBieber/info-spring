# AGENTS.md — 在这个仓库里写代码之前先读

这份是**开发守则**，给改 Info Spring 代码的人和 AI 看。Info Spring 的使用说明不在这里：它在 MCP 工具描述和工具返回里（`backend/src/server/tools.ts`），用户怎么装见 `docs/安装提示词.md`。

## 唯一发布线

- **只有 `main` 是发布线，也是唯一的构建来源。** 不要从其他分支构建、部署，也不要把别的分支内容混进来。
- 新改动直接在 `main` 上做；做实验可以开分支，但**部署只认 `main`**。
- 远程仓库是 `IsacBieber/info-spring`。开工前先 `git fetch`：用户在 Windows 和 Linux 服务器两处开发，另一边可能刚推过。
- 发版：推一个 `v` 开头的标签，`.github/workflows/release.yml` 会编出 Windows、Linux 两个单文件程序挂到 Releases。

## 改完怎么算完（两条都过才算）

1. `bun run typecheck` 和 `bun test`，必须全绿（含 `backend/test/build` 的打包测试；动过前端先在 `frontend` 里 `npm run build`，打包测试会把网页一起内嵌）。
2. 动过 `backend/src/server/**` 或 `frontend/**` 的话：在部署用的 Linux 机器上跑 `bash scripts/deploy.sh`（脚本按 Linux 写，Windows 上跑不了；在 Windows 上开发时只做第 1 条，部署留到服务器上）。

`scripts/deploy.sh` 会依次做：前端构建 → 单文件打包 → 停服务 → 换二进制 → 起服务 → **逐个冒烟 `/`、`/api/settings`、`/api/library`、`/api/fs/dirs`、`/api/trees` 必须全 200** → 打印新网址。任何一步失败都会停下。

**不要绕过这个脚本手工 `cp` 二进制**——历史上就是手工换包，把缺接口的包换上去、网页设置页 404。

## 代码在哪

| 位置 | 做什么 |
|---|---|
| `backend/src/engine/` | 内存里的当前状态。`state.ts` 是状态的形状，`apply.ts` 是**唯一**把事件套到状态上的函数，`library.ts` 是唯一写入口（追加事件 + 套用，一个事务，失败整体回滚），另有快照、摘要、视图 |
| `backend/src/persist/` | SQLite 账本：事件、原文、调用记录、快照。只追加，表上有触发器禁止改删 |
| `backend/src/rules/` | 写入检查，一条规则一个函数（B/C/D 组），编号对应《程序规则总表》 |
| `backend/src/ops/` | 各个操作：读（`read.ts`）、写（`write.ts`）、复核（`review.ts`）、评审（`queue.ts`）、笔记、网页取数（`web.ts`）、维护 |
| `backend/src/server/` | 常驻服务（`service.ts`）、操作表与权限（`ops-table.ts`、`dispatch.ts`）、MCP（`mcp.ts`、`tools.ts`）、命令行（`cli.ts`、`client.ts`） |
| `shared/` | 前后端共用：事件和请求的结构（`schema/`）、文字处理（`text.ts`）、版面常数（`layout.json`） |
| `frontend/src/` | 网页（React）。`state/data.tsx` 从 `/api/snapshot` 取全库，`lib/api.ts` 发写操作 |
| `scripts/` | `build.ts` 打包（网页内嵌进可执行文件），`deploy.sh` 部署，`perf.ts` 性能验收（手动跑，`bun run test:perf`，造库要几分钟） |
| `backend/test/` | 和源码一一对应：`engine/`、`rules/`、`ops/`、`server/`、`shared/`；`conformance/` 对照 `docs/design/` 的两份文档；`build/` 打包出单文件再跑一遍；`support/` 是共用的工具（临时库、固定场景、随机事件生成器、按定义直接算的参考实现） |

## 不能破的规矩

- **库只追加。** 不改、不删任何事件；“改”就是追加一条新事件。当前状态全由 `apply` 从事件算出，不另存派生值。
- **执行者由入口决定，不看请求里自报的身份。** 网页是 `user`；MCP 和命令行是 `agent:<SPRING_MODEL>`。评审决定、撤回、笔记、设置只能从网页做；改记录只能由 Agent 做。
- **业务代码不取当前时间。** 时间由入口给（`OpContext.at`），同样的输入一定得到同样的结果。事件时间只供显示，不参与任何判断。
- **服务只听本机。** 只监听 `127.0.0.1`，只接受本机 Host（防 DNS 重绑定）；网页写操作要口令且要同源。新加接口照这个来。

## 常见改动要动哪几处

- **加一种事件：** `shared/schema/events.ts`（类型和 `ALL_EVENT_TYPES`）、`shared/schema/event-schemas.ts`（zod）、`backend/src/engine/apply.ts`（怎么套用）；状态里新加了字段的话，`engine/snapshot.ts` 也要能存能还原。补测试，`bun test` 里的引擎对照、快照、重放测试会把漏掉的地方查出来。
- **加或改一条写入规则：** `backend/src/rules/` 对应组的文件；新错误码写进 `shared/schema/errors.ts`，并同步《程序规则总表》附录（测试会对照两边的码一一对应）。
- **改 MCP 工具描述或场景说明：** `backend/src/server/tools.ts`，**必须同步改** `docs/design/2026-10-26-Agent接入.md` 第 2、4 节，测试逐字比对。
- **网页要一个新读接口：** 在 `ops/` 写操作，登记到 `server/ops-table.ts` 的 `readOps`，再在 `service.ts` 的 `WEB_READS` 给它一个路径。写操作登记到 `userOps`，网页经 `/api/op` 调用。

## 本地开发

**不要拿用户的真实库做开发测试。** 用一个临时目录当库：

```text
SPRING_HOME=<临时目录> SPRING_MODEL=dev bun backend/src/server/cli.ts serve     # 起服务（源码直接跑）
```

前端热更新：从 `<临时目录>/service.lock` 读出端口和口令，再

```text
cd frontend && SPRING_PORT=<端口> VITE_SPRING_TOKEN=<口令> npm run dev
```

`/api` 会转给服务。改了后端要重启服务，端口会变，前端开发服务器也要跟着重启。

## 端口每次会变

服务重启后端口是随机的，以 `spring web` 打印的地址为准；别人的旧标签页会失效，这是正常的。

## 库数据

- 库在 `~/info-spring`（可用 `SPRING_HOME` 覆盖），是只追加的事件账本。
- 换程序、回滚程序都**不影响库数据**；但不要 `rm -rf` 这个目录，也不要在服务运行时手工改库文件。
- 备份：`spring backup`。

## 红线

- 开发时不要动 `~/.dsh/skills/**`、`~/.dsh/AGENTS.md` 和其他 Agent 的全局指令文件（那是用户本人的）。唯一的例外是安装提示词第 5 步写的那一段，它前后有 `info-spring:start` / `info-spring:end` 标记，只动标记之间的内容。
- 不要把设计稿、研究资料、截图塞回仓库（它们已被移出，历史里还有）。`docs/design/` 只留被测试校验的两份。
- 不要给仓库加新的发布分支；`main` 之外的分支一律视为临时实验。
- 不要为了让内容通过检查规则去绕规则（自动替用户回答“问人”、往原文里加字凑条件、编造缩写解释）。规则拦下来的，要么改内容，要么问用户。

## 发布同步（两个远端）

- `origin` = GitHub `IsacBieber/info-spring`；`codehub` = `codehub-y.huawei.com/h30085625/info-spring`。
- 先推 GitHub（`git push origin main`），再一条命令同步 CodeHub：`bash scripts/sync-codehub.sh`。
  它自己会：起隧道、临时解除 `main` 保护、推共享提交、渲染 CodeHub 版安装提示词、恢复保护、把本地切回 `origin/main`。
- **不要手工往 CodeHub 推**，也不要在 CodeHub 仓库里手改 `docs/安装提示词.md`：
  这个文件按仓库渲染（GitHub 版只写 GitHub，CodeHub 版只写 CodeHub），
  GitHub 仓库里提交的是源文件，CodeHub 版由 `scripts/render-codehub-prompt.py` 生成。改提示词请改源文件再跑同步脚本。
- 所以两个仓库的 `main` 会差一个提交（CodeHub 仓库多一个“本地渲染”提交），这是**预期**的，别去“对齐”它。
- CodeHub 的 `main` 是保护分支，禁止强推；旧版 Python 历史保存在 `archive/python-v0.1.11` 分支。
- 凭证在 `~/.git-credentials`（codehub 一条）；没有凭证会报 `HTTP Basic: Access denied`。
- 隧道自动起：`sh ~/.git-certs/start_tunnel.sh`（看 44302 端口）；推送要清 `no_proxy`（含 `.huawei.com`），脚本已处理。
