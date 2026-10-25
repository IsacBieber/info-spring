# Info Spring 后端实现进度（给人和 Agent 看的交接）

> 这是实现过程的记录，不是设计规格；规格以 `docs/design/` 为准。

## 里程碑状态

| 里程碑 | 分支 | 提交 | 状态 |
|---|---|---|---|
| M0 骨架与错误码 | `m0-skeleton` | 9551f8a | ✅ 完成 |
| M1 文字处理 | `m1-text` | b30d176 | ✅ 完成 |
| M2 存储、P1–P9、重放与摘要 | `m2-store` | 8c2bd52 | ✅ 完成 |
| M3 状态类 S1–S6、矩阵、依据树 | `m3-state` | 30e6939 | ✅ 完成 |
| M4 提交流水线（B/C/D 检查） | `m4-write` | 见 git | ✅ 完成（T-30 里 M5–M7 才有的码留到对应里程碑） |
| M5 读操作与搜索 | `m5-read` | 见 git | ✅ 完成（note/queue 接口留空到 M8/M7） |
| M6 复核 | `m6-review` | 见 git | ✅ 完成（T-53 的 G 组检查在 M7） |
| M7 评审队列与回滚 | `m7-queue` | 见 git | ✅ 完成（T-57 的精确读集闭包留到 M11） |
| M8 笔记与文件夹 | `m8-notes` | 见 git | ✅ 完成 |
| M9 入口与服务 | `m9-service` | 见 git | ✅ 完成（stdio MCP 传输与工具描述逐字校对待 M12/M13 收尾） |
| M10 网页接口与 SSE | `m10-web` | 见 git | ✅ 完成（前端改为 useData() 取数留到 M12 与打包一起） |
| M11 自检/备份/设置/拟合 | `m11-selfcheck` | 见 git | ✅ 完成 |
| M12 打包 | `m12-build` | 见 git | ✅ 完成（前端产物未内嵌、MCP stdio SDK 未接） |
| M13 实地 | `m13-field` | 见 git | ◐ T-99 清单与自动化部分已交付；两个客户端的人工实测待跑（见 docs/field/T-99-实地测试清单.md） |

每个里程碑从上一个里程碑分支的顶端开新分支；`main` 只在最初导入文档时提交过。

## 当前约定（实现层面，不是规格）

- 开发环境：Bun 1.4.4；`bun test`、`bun run typecheck` 必须全绿才提交。
- 派生表摘要在 `d_hash`；`DERIVED_TABLES = P1–P9 + S1–S6`。
- 存储层对外入口是 `backend/src/store/store.ts` 的 `Store`；写入一律 `appendEvents`（一个事务）。
- 事件 payload 形状见 `shared/schema/events.ts` 文件头；zod 请求校验在 `shared/schema/requests.ts`（M4 起）。
- 编号：记录 `r<n>`、关系 `rel<n>`、问题 `q<n>`、令牌 `tok<n>`；原文编号 = 内容 SHA-256 前 16 位十六进制。

## 已知实现简化 / 待换代

1. **S3 依据树**：现为每次写入后全图 BFS；4.2 的增删边局部重算在 T-90 性能验收前替换。
2. **S6“触及”口径**：事件里写明的记录（含移动旧父、撤回关系两端）。
3. **“并/问”格的强制**在 M4 写入检查里；M3 只保证矩阵标对。
4. **重放校验的检查点/分段**在 M11 补；当前是全量重放。

## 需要用户拍板的（实现里已按注释里的假设做了，改起来是小改）

1. 网页专用错误码（REVIEW_STALE 等 4 个）在 `errors.ts` 里 `next: null`、`reason=页面显示原文`。
2. `INTERNAL` 的原因文字（文档只定了下一步文字）。
3. `content_revised.value` 的具体形状（title/purpose/detail/key:<id> 用字符串；key_add 用 {kp_id?,text,cite?}）——M4 校验沿用此假设，若与规则总表冲突需调整。
4. “移动后 root 的 `is_root`”：无父节点且有根现状即算根；根移到别的记录下后不再是根。
5. `findQuote` 找不到时的“重合字”用最长公共子序列（按码点）。

## 里程碑未完成时的工作区

未提交的改动只在工作区/当前分支，不要误以为已生效。下一轮继续前先 `git status`、`git log --oneline` 确认。
