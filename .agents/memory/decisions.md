# Decisions

## 0001 Role And Task Artifacts

- Role definitions live in `.agents/roles/`.
- Machine-readable routing metadata lives in `.agents/roles.json`.
- Runtime task state belongs under `.runtime/agents/` and is ignored by Git.
- Sub Agents do not commit or push. The Coordinator owns integration and delivery.

## 0002 AI Strategy Page Step Wizard

- `AiStrategyPage` 由四段平铺改成分步向导：描述 / 检查规则 / 回测设置 / 回测结果，一次只渲染当前步骤。
- 步骤就绪由数据决定：draft 解锁步骤 2，version 解锁步骤 3，jobId 解锁步骤 4；`?version=` 深链落在步骤 3，`?job=` 落在步骤 4。
- 保存版本后自动进入步骤 3；规则编辑与 JSON 高级模式留在步骤 2。
- 样式类名是跨任务契约：`.ai-steps/.ai-step/.ai-flow/.ai-step-body/.ai-rail/.ai-examples/.ai-advanced`，前端与样式任务分别写入不同文件，不共享文件所有权。
- 费用与交易规则收进 `.ai-advanced` 折叠，标的、区间、初始资金、买入预算常驻可见。
- 结论：e2e 需要显式跳步。`e2e/ai-strategy.spec.ts` 增加 `goStep(page,n)` 辅助，断言与 `AI_LIVE_TEST` 语义不变，`?version=` 类用例（预算/资产/图表）无需改动。

