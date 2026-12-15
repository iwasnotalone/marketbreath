# 实验室离线评测

运行 `npm run test:contracts` 验证三个 JSON Schema 的边界和计分逻辑。运行 `npm run evals -- --report .runtime/lab-report.json` 复现历史故障，并与 `evals/baseline.json` 比较。省略 `--report` 只打印 JSON。可用 `--baseline .runtime/lab-report.json` 与上次报告比较。需要 Python，可通过 PYTHON_BIN 指定。

- plan 对应 parseRouting 归一化后的方案正文。持久化时附加的确认状态不得混入正文。
- snapshot 对应 Python lab_runtime.snapshot()，其中 coverage 是可用股票，symbols 是已读取的标的。
- result 对应服务器 normaliseResult() 处理后的展示内容，执行记录另含版本、标识和快照。contracts/validate.mjs 额外校验跨字段关系。
- cases.mjs 的 source 指向故障修复提交或当前实现与测试。固定模型输出和合成行情仅用于离线重放。行情通过真实 Python 运行时读取，脚本仅编译检查。未调用模型、实盘行情或系统沙箱，得分不能衡量模型生成质量。
- 每例断言全部通过得 1 分，否则得 0 分。按行为、数值和全体案例分别计算平均分。缺失基线案例或任一断言失败时命令返回非零。提示词以路由和脚本常量的 SHA-256 追踪，变化记录在 changedPrompts。审查报告后人工更新基线，运行命令不会自动提升基线。
