# Info Spring 理论第二版与可复现验证

日期：2026-10-24。

## 阅读

从 `统一理论第二版.md` 开始。第 0 节给出正式勘误，第 2–7 节处理六项核心审查意见，第 8 节组合保证，第 10 节逐项回应，第 11 节列实际验证范围。

本轮没有修改 Info Spring 产品，没有运行真实知识库，没有评测公司模型，也没有使用证明助手。原版论文与原程序保存在 `inputs/`；加固版验证器没有修改原来的数学比较条件。

## 检查归档内容

在解压目录中，先执行：

```sh
python validation/verify_manifest.py
```

此命令只核对清单中文件的长度与 SHA256；它不证明内容真实或程序正确。

## 重新运行

需要 Python 3.10+，只用标准库：

```sh
python validation/run_checks.py
```

驱动器会：重建加固版旧检查器；普通模式重跑原检查并与原结果比较；分别在普通、`-O`、`-OO` 下运行加固版与新增检查；执行四类负对照；重现原 assert 缺陷并验证修复后能拦截。

正确的负对照会生成带异常的 `.log`，而驱动器应整体输出 PASS。这不是测试失败，而是检查器成功拒绝故意注入的错误。驱动器将负对照逃逸视为失败，并以非零状态退出。

结果写入 `results/`，会更新耗时和环境字段。因此重新运行之后，归档清单中的原结果哈希可能改变；应先核对归档，再重跑。比较跨运行结果时，允许忽略 `python`、`elapsed_seconds` 和 `optimize` 字段。

单独执行新增检查：

```sh
python validation/verify_v2.py --out results/my_run.json
python -O validation/verify_v2.py --out results/my_run_optimized.json
```

旧统计检查仍采用浮点数及容差。新增理论检查的决定性数值比较采用精确有理数。有限检查不是一般数学证明，测试数量不是独立样本数量。

## 重点文件

- `统一理论第二版.md`：修订后的理论、完整证明与保证边界。
- `独立复核入口.md`：下一位复核者应检查的具体条件和反例。
- `validation/verify_v2.py`：新增有限模型检查。
- `validation/harden_baseline.py`：按语法位置替换原脚本的 assert，保留原代码注释与比较条件。
- `validation/verify_unified_hardened.py`：生成后的加固旧检查器。
- `validation/run_checks.py`：三种优化级别及负对照驱动器。
- `results/runner.json`：本轮执行记录。
- `results/source_verification.json`：原包与原 MANIFEST 的核对结果。
- `MANIFEST.json`：本包文件长度与 SHA256 清单，不包含清单自身。
