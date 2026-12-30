---
name: market-breadth-dev
description: 在 market-breadth（复盘啦）仓库接手开发、定位故障、修改功能和验收交付。适用于市场广度、股票研究、AI 实验室、策略回测以及两套后端的工程任务。纯行情解读、投资讨论或其他仓库的开发无需使用。
---

# 市场广度项目开发

V5 开发入口：在任务树运行 `npm run -s harness -- start "任务标题"`，按 skills 输出执行仓库根 `.agents/protocols/superpowers.md` 对应条目；关键业务先 red 后实现，修复需 diagnose，交接前 finish。不重复建队列或计划。

从本文件所在目录上溯三级到仓库根目录，以下命令在根目录运行。以 [AGENTS.md](../../../AGENTS.md) 为项目规则来源。先判断用户要只读分析、实施修改还是部署。只读任务不改文件、不建队列、不提交，对会写入或调用外部服务的测试只给验证计划。不要把开发交付扩大成线上部署。

## 接手与定位

- 主 Agent 默认只读[近期进度](../../memory/progress.md)，按需查阅[协作流程](../../README.md)、[架构](../../memory/architecture.md)和[决策](../../memory/decisions.md)。用 `git status -sb` 和 `git log -5 --oneline` 确认实际基线。已有本地队列时执行 `npm run agents -- status` 和 `npm run agents -- validate`。队列只反映本机，进度冲突时核对实际提交与代码。
- 开工前说明已有进展、本轮边界、可观察的验收结果。排障时先记录复现输入、失败阶段、运行版本和环境。避免输出密钥、账户原文或整份环境配置。
- 登录、额度、存储和异步研究先查目标实例的 `AGENT_STACK`、`server/platform/config.mjs` 与 `server/index.mjs`。已登录时可用 `/api/research/capabilities` 的 stack 交叉核对。开发机配置不能证明云端模式。PostgreSQL 走 [平台指南](../../../docs/agent-stack.md)，Windows 联调看 [原生开发](../../../docs/native-development.md)。SQLite 走 `server/research.mjs` 和 `server/research-store.mjs`。AI 实验室路由两种模式共用。

## 分工与集成

跨模块改动、故障复盘和 CI 验收时，先按[验证与经验沉淀](references/verification.md)检查规格、隔离、回归和交接。

主 Agent 遵守[协调职责](../../roles/coordinator.md)。简单任务单 Agent 处理。复杂或跨模块开发使用独立精简上下文，先对齐请求、响应、异常和样例，再用 `spawn_agent` 为涉及的前端、后端、量化等模块分别创建独立子 Agent。给出任务编号、依赖、独占写入文件和验收条件。独立工作优先并行，名额不足则分批。子 Agent 仅处理获派范围，将变更和验证证据交回主 Agent。

按[分工与模型选择](../../README.md#按任务分配模型与上下文)执行 Harness 的 team 建议。低风险局部修改单人完成。复杂、跨模块或高风险任务在实现后另建未参与实现的 reviewer 和 QA 两个独立子 Agent，仅检查本次 diff、相关风险和验收行为。修复问题后复验。记录真实标识和结果，工具缺失时明确说明受限原因与未完成项。队列 CLI 负责状态管理，应用内部的 LangGraph 负责运行时研究，两者均不能代替开发委派。

## 按风险选验证路径

普通入口和命令见根指南的“按任务找代码”。按任务选读下表，避免把同名功能当作同一条执行路径。

| 场景 | 追踪与验收 |
| --- | --- |
| 广度、盘中与市场环境 | 从采集产物沿 API 到图表。核对交易日、有效覆盖、停牌与剔除，披露当前股票池回溯偏差。参见 [盘中接口](../../../docs/api/intraday.md)、[P1](../../../docs/api/P1.md)。 |
| AI 实验室 | 按[实验室设计](../../../docs/ai-quant-lab.md)追踪 LabPage、server/lab.mjs、lab_market.py、lab_runner.py 与 lab_runtime.py。检查确认前不执行、实际数据覆盖、快照与脚本绑定、失败展示、刷新回放。按 [P0](../../../docs/api/p0.md) 核验目标系统隔离，隔离不可用时保留错误。 |
| 回测和策略 | 普通胜率报告分别核对触达统计与连续资金账本。优化检查训练与验证分段。AI 策略沿规则校验、受控编译到 AKQuant 成交，核对资金、费用、复权、交易时点和基准。用独立计算复核关键数字。 |
| 平台对话和额度 | 查看[研究编排](../../../docs/api/research-graph.md)和[额度](../../../docs/ai-credits.md)。检查任务归属、失败重试与重复计费，避免在 SQLite 请求平台专属接口。 |

本地仅跑受影响的检查，全量交给 CI。工具只返回摘要和失败日志。故障先复现再补回归。前端运行 `npm run build` 及对应浏览器用例，后端和 Python 运行受影响的测试。实验室可用 `node --test server/lab.test.mjs`、`python -m unittest discover -s scripts -p "test_lab*.py"`、`npx playwright test e2e/lab.spec.ts`。检查 spec 中的拦截、跳过条件和运行实例。涉及真实模型、数据源或外部写入时核实授权与依赖。单标的通过不能证明批量筛选可用，真实测试要匹配用户场景。

成交额前 500 的真实浏览器用例需启用 `LAB_LIVE_500=1`。先检查 `playwright.config.ts` 的 baseURL，默认是本机。核对榜单排名、历史区间、基准交易日、有效与剔除数量，以及刷新后的结果。不要把本机测试当作云端验收。

## 交付

回复仅给结果、问题和必要操作。详细证据写入项目记录。

区分单元测试、模拟流程、真实联调和部署验证，写清实际执行命令、结果及未验证项。开发任务更新进度和工作记录，重要决定同步决策。按根指南核对暂存范围、提交与推送结果，保留无关改动。汇报实际子 Agent 分工、审查结论和提交哈希。
