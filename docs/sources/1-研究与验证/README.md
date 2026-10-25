# Info Spring 研究与验证包

日期：2026-10-24。

## 阅读入口

`研究报告.md`：第一节之前是决策摘要；正文区分用户提供的基线、外部成熟方法、本轮设计、数学假设和实际检查。

## 文件

- `verify_design.py`：独立有限模型，只使用 Python 标准库；不访问网络或真实知识库。
- `model-results.json`：本轮实际运行结果、计数、环境和脚本摘要。
- `knowledge-candidate.schema.json`：研究用候选表单；不是已实现的 spring API。
- `candidate-example.json`：合成数据示例；120/100 cycles 不是用户真实实验数据。
- `make_contract_example.py`：生成表单示例及校验结果，需要 jsonschema。
- `schema-example-results.json`：非法结构被拒绝，以及“结构合法仍可能意义不明”的对照。
- `MANIFEST.json`：包内各文件摘要及本轮环境。

## 复现独立模型

```bash
python verify_design.py --output model-results.json
```

重新生成 schema 示例时，需要已安装 jsonschema：

```bash
python make_contract_example.py
```

## 保证边界

本包没有修改 Info Spring、没有读取其真实库、没有调用公司的 Flash/27B/100B、没有做浏览器或实际事务测试。
有限模型与 schema 示例不是生产实现。不要把候选 JSON 直接交给现有 `spring apply`。
真实实现仍需将每个不变量对应到具体写入、删除、恢复、读取和应用路径，并运行产品差分与故障测试。
