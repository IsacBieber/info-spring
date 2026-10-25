# Info Spring 理论收敛版

这是一份第二版的理论补充与独立模型包，不是 Info Spring 插件、迁移脚本或产品补丁。

## 阅读入口

先读 `理论收敛版.md` 的“读者入口”。本轮只推进三件事：起点实例与条件传播、可执行验证的有限实验子类、成本/风险/覆盖/等待的联合可行域。第 5 节连接中断接续与有界维护，第 6 节给出理论冻结与实践验收条件。

`inputs/统一理论第二版_只读基线.md` 是本轮读取的二版副本，不是修改后的二版。原二版包 SHA256：

`bdee8386bb65af02641c4d0d1ad42ecd757dba27b8685ece7973b4cb58d43310`

本包不重复嵌套此前全部验证包，也不声称本轮重跑了它们。

## 运行

需要 Python 3.10 或更新版本，只用标准库。已在 Python 3.13.5 下实际运行。

```bash
python verify_convergence.py
python -O verify_convergence.py
python -OO verify_convergence.py
python verify_convergence.py --suite
```

`--suite` 会重新生成 `results/` 下三个模式的结果和 `runner.json`。最后一个命令在三种模式下运行 8 组正向检查，并运行 8 种故意变异，共 24 个负对照。负对照必须退出 1、返回 `FAIL`，且命中预期的稳定 `check_id`，才算拦截成功；解析失败、导入失败或别的错误不会冒充成功。

例如：

```bash
python -O verify_convergence.py --mutate root_filter
```

预期退出 1，错误编号 `ROOT_INSTANCE`。

## 结果解释

所有计数均是独立小模型中的检查数量，不是公司模型正确率、真实实验次数或产品吞吐。假设标签的 64 个规则系统使用固定随机种子生成；抽查概率采用精确分数与有限集合计数，不是蒙特卡洛估计。有限接续模型不包含自然语言理解或真实外部执行。

脚本中的 `Task`、`Root`、`Rule` 等只是独立模型对象，不表示 Info Spring 需要增加这些顶层节点。固定服务时间和成本仅用于受限可行域，实际值须测量并验证适用前提。

## 文件校验

`MANIFEST.json` 记录本包其他文件的字节数及 SHA256，不包含自身。校验摘要保障文件身份，不证明数学结论或输入真实性。
