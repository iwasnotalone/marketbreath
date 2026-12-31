# market-breadth 项目指南

这是一个面向沪深市场的研究应用，包括市场广度看板、股票分析、知识库、策略编辑和回测。React + TypeScript 前端从 `src/main.tsx` 进入，Express API 从 `server/index.mjs` 进入，行情采集和回测计算在 `scripts/` 下的 Python 模块中。以下路径和命令均相对于 `market-breadth/`。

## 按需协作与精简输出

简单修改由单 Agent 完成。复杂或跨模块开发按下列规则分工。子 Agent 用独立上下文（fork_turns="none"），只传目标、相关文件、必要依赖与验收条件，按需补充。
审查只看本次 diff 和关联风险，返工复查变动点。开发阶段只跑受影响的测试，全量验证交给 CI。工具输出只保留摘要和失败日志，保留退出码。回复只报结果、问题和必要操作，详细证据放工作记录。

复杂或跨模块任务遵守以下规则。

1. 主 Agent 必须调用 `spawn_agent` 创建真正的子 Agent。每个子 Agent 有独立上下文、明确的任务目标、文件范围和验收条件。读取角色说明、写入任务队列或在同一会话中切换角色均不能替代实际委派。
2. 前端、后端、量化计算按涉及的模块分别委派给对应的子 Agent。独立任务优先并行，同一文件同时只允许一个写入者。并发名额不足时分批执行。
3. 实现完成后，另行创建两个未参与该功能实现的独立子 Agent，分别负责代码审查和 QA 验收。QA 分开报告模拟测试与真实业务全流程测试，写明未执行项、原因和验证缺口。
4. 主 Agent 负责集成、处理冲突、核对证据、最终验证和 Git 提交推送。交付时列出实际创建的子 Agent 标识、分工及执行结果，按[协作流程](.agents/README.md)记录。
5. 环境无法创建子 Agent 时必须明确告知用户原因、实际执行方式和缺失的独立检查，禁止把单 Agent 工作描述为多 Agent 协作。

## 跨会话接手与交付

1. 主 Agent 默认只读[近期进度](.agents/memory/progress.md)，按需查阅[协作流程](.agents/README.md)、[架构](.agents/memory/architecture.md)和[关键决策](.agents/memory/decisions.md)，按任务打开关联的 docs 文档。只讨论时遵守用户指定的范围。
2. 用 `git status -sb` 和 `git log -5 --oneline` 核对分支、提交与未提交改动。已有本地队列时运行 `npm run agents -- status` 和 `npm run agents -- validate`。新机器从进度和关联提交恢复，空队列不表示没有历史任务。进度与代码冲突时先核实差异，保留其他人的工作。
3. 开工前简述已知进度、本次范围和验证计划。只执行用户授权的任务，暂缓项等用户明确重启。多人并行时按协作流程约定文件归属，本地队列无法锁定另一台机器的文件。
4. 每次开发交付、暂停或移交时，由负责集成的 Agent 更新当前进度和工作记录，注明验证缺口、阻塞及下一步。重要决定及原因写入关键决策，架构或需求变化同步相应文档。提交时将相关记录与变更一起纳入 Git。只读任务不写文件。

## 技术选型原则

优先复用项目已有、且社区成熟的方案，不重复造轮子。评估顺序：

1. 项目内已引入的库/框架（先查是否已有等价能力，禁止另起炉灶）
2. 生态主流、文档完善、活跃维护的成熟方案
3. 仅在无法复用、或确有强需求时才自研

引入新依赖前必须自问：

- 项目内是否已有等价能力（先 Grep / 查依赖，勿重复）
- 是否为主流方案（有明确维护者、活跃维护、稳定版本）
- 引入后是否值得长期维护（避免为一个轻量脚本引入重型框架）

### 本项目已定型技术栈（开发时默认沿用）

| 领域 | 选型 | 说明 |
| --- | --- | --- |
| Agent 编排 | LangGraph + LangChain | 多步状态机、工具调用、持久化 |
| 工具/数据协议 | 对齐 MCP | 与外部工具、数据源交互的标准 |
| 后端框架 | Express（Node.js） | 平台版 PostgreSQL + Redis + RabbitMQ |
| 前端 | React + TypeScript + Vite | |
| 行情/量化计算 | AKShare / Python 脚本 | 沙箱回测、选股 |
| 可观测 | OpenTelemetry | trace / metrics |
| 数据校验 | zod（Node） | 请求/响应结构校验 |

> 新增或替换以上选型，须在 `.agents/memory/decisions.md` 记录原因，经主 Agent 确认后再落地。

## 先确认后端模式

`server/index.mjs` 根据 `server/platform/config.mjs` 选择路由。处理登录、研究任务、存储或队列问题时，先确定复现环境使用哪套实现。

- **平台模式**由 `AGENT_STACK=postgres` 启用。研究 API 从 `server/platform/routes.mjs` 查起，异步任务沿 `dispatcher.mjs`、`worker.mjs` 和 `pipeline.mjs` 追踪，这三个文件都在 `server/platform/`。PostgreSQL、Redis 和 RabbitMQ 的分工与部署见 [平台文档](docs/agent-stack.md)。
- **旧版模式**使用 SQLite，研究任务入口是 `server/research.mjs`，持久化在 `server/research-store.mjs`。容器配置分别见平台版 `compose.yaml` 和旧版 `compose.legacy.yaml`。README 中的 SQLite 运维说明适用于旧版。

## 按任务找代码

| 任务 | 从哪里开始 | 验证入口 |
| --- | --- | --- |
| 月度、年度广度数据异常 | 沿 `scripts/collect_month.py` → `data/breadth-month.json` 或 `data/breadth-year.json` → `server/index.mjs` 中的广度路由追踪。采集调度见 `scripts/breadth-scheduler.mjs` | `scripts/test_collect_month.py`、`server/breadth-scheduler.test.mjs` |
| 广度看板展示 | 看板与路由在 `src/main.tsx`，图表在 `src/components/BreadthChart.tsx`，样式从 `src/breadth.css` 查起 | `e2e/dashboard.spec.ts` |
| 股票分析、普通策略回测 | 从 `src/pages/AnalysisPage.tsx` 或 `src/pages/BacktestPage.tsx` 找到请求，再按后端模式定位处理器。行情与研究计算见 `scripts/research_worker.py` | `scripts/test_research_worker.py`、`e2e/research.spec.ts` |
| AI 策略生成与 AKQuant 回测 | 从 `src/pages/AiStrategyPage.tsx` 进入。规则校验看 `server/ai-strategy-spec.mjs`，代码生成看 `server/ai-strategy-compiler.mjs`，回测执行看 `scripts/ai_backtest_worker.py`。模型输出须经过规则校验和受控编译 | `server/ai-strategies.test.mjs`、`scripts/test_ai_strategy.py`，成交预算用例见 `e2e/ai-fixed-budget.spec.ts` |
| 知识库、额度与计费 | 知识库页面在 `src/pages/KnowledgePage.tsx`，平台检索流程见平台文档。计费规则与 API 从 `docs/ai-credits.md` 和 `server/platform/billing-routes.mjs` 查起 | `e2e/strategy-knowledge.spec.ts`、`server/billing.test.mjs` |

广度历史统计使用当前沪深 A 股股票池回溯，有幸存者偏差。核对涨跌家数时，同时检查实际交易日、有效覆盖和剔除原因。完整计算口径见 [README 的数据说明](README.md#数据如何得到)。

## 运行与验证

- Node.js 版本要求为 22.12.0 及以上。开发前端和 API 用 `npm run dev`。在 Windows 上联调完整平台时，按 [原生开发文档](docs/native-development.md) 初始化依赖，用 `npm run native:status` 查看服务状态。
- 前端类型检查和生产构建用 `npm run build`。Node 和 Python 单元测试用 `npm test`。只改一个模块时可单独运行，例如 `node --test server/data.test.mjs` 或 `python -m unittest discover -s scripts -p test_collect_month.py`。
- 浏览器测试按任务选择 `e2e/` 下的用例，例如 `npx playwright test e2e/dashboard.spec.ts`。平台 UI 测试有独立配置，使用 `npm run test:platform:ui`。真实行情联调的开关与依赖见对应 spec。

定位实现时可将搜索限制在源码和测试目录，例如 `rg -n 'breadth/month' src server e2e`。排查具体运行结果时再打开对应的 `data/` 文件或日志，可跳过 `.runtime/`、`node_modules/`、`dist/` 和历史任务产物的大范围扫描。

## 开发完成后重启服务

每次开发完成并通过相关检查后，主动重启本项目受影响的本地应用服务，保持当前后端模式和端口。涉及静态前端时先重新构建。已停止的服务直接启动。重启后检查健康接口及本次改动对应的页面或接口，交付时说明结果和未验证项。保留无关进程和数据服务，线上部署另按用户指示执行。

## 提交代码

每次完成代码修改并通过相关检查后，将本次改动提交并推送到 [iwasnotalone/marketbreath](https://github.com/iwasnotalone/marketbreath)。提交前检查暂存范围，排除本地环境配置、凭据、数据库和运行产物。交付时注明提交哈希和推送结果。
