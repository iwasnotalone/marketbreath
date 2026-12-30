# 业务操作与验证

## Control 复现用户操作

1. 记录目标地址、版本、测试身份角色、输入和预期。核对目标实例的 `server/platform/config.mjs` 与实际环境。`AGENT_STACK=postgres` 走 `server/modules/research/pg.controller.ts`，异步任务跟踪 `server/platform/` 的 dispatcher、worker、pipeline。SQLite 从 `server/modules/research/research.controller.ts` 查起。共用入口见 `server/index.mjs` 和 `server/app.module.ts`。跨栈变更分栈验收。若目标版本尚未迁移到对应模块，平台入口查 `server/platform/routes.mjs`，实验室查 `server/lab.mjs`，模块测试改用 `server/lab.test.mjs` 和 `server/billing.test.mjs`。
2. 本机开发用 `npm run dev`。浏览器打开对应页面，保留网络记录，按下表操作。对照请求参数、响应、任务终态、页面和刷新结果。失败时记录首个不符步骤、状态码及脱敏任务标识。涉及布局再测 390×844 和桌面。
3. 只用授权的环境、账号和额度。先检查 Playwright 的 baseURL、夹具、拦截与跳过条件。禁止为测试改生产余额、绕过沙箱或代替用户确认真实执行。不得保存令牌、账户原文或完整环境配置。

## Verification 独立核验

按影响选行。以原始记录和约定口径手算预期，写明单位、取整、允许误差及实测差异。页面与 API 一致只证明展示一致。

| 场景 | 浏览器操作 | 核验与回归入口 |
| --- | --- | --- |
| 广度 | 打开 `/`，切换周期、拖动日期窗口，对齐指数与广度交易日 | 对照采集明细、`data/breadth-month.json`、`/api/breadth/month`。例如 10 只中停牌剔除 2 只，余下涨 5、跌 2、平 1，有效覆盖 8/10。核对缺失原因，注明当前股票池回溯偏差。见 `scripts/test_collect_month.py`、`e2e/dashboard.spec.ts`。 |
| 研究与回测 | 在 `/analysis` 选股，再到 `/backtest` 核对标的、填写日期，点「提交回测任务」，查看成交明细及假设。另测非法规则被拒 | 跟踪 `/api/research/backtests` 与 `scripts/research_worker.py`。按实际成交价买 100 股每股 10 元、卖 11 元，若费用合计 12 元，净利 88 元。逐笔核对现金和持仓，分开统计触达率与资金收益。见 `scripts/test_research_worker.py`、`e2e/research.spec.ts`。 |
| AI 策略 | 在 `/ai-strategies` 选定版本、设置预算并回测，重开报告 | 从 `server/modules/strategy/` 的规则校验、受控编译追到 `scripts/ai_backtest_worker.py`，逐笔复核预算、复权、成交时点与基准。见 `scripts/test_ai_strategy.py`、`e2e/ai-fixed-budget.spec.ts`，后者需 `AI_LIVE_TEST=1`。 |
| AI 实验室 | 打开 `/analysis?lab=reverse` 提问，确认方案出现前后均未执行。获授权后点「开始研究」，观察 confirm → script → run，再刷新 | 对照 `server/modules/lab/lab.controller.ts`、快照、脚本及结果。前 500 场景复核排名日、历史窗口、基准、有效与剔除数。隔离失败应显示错误。见 `server/modules/lab/tests/lab.test.mjs`、`e2e/lab.spec.ts`，实网用例需 `LAB_LIVE_500=1`。 |
| 平台计费 | PostgreSQL 测试用户打开 `/account` 记录余额，完成一次授权请求并检查同一请求重试。普通用户访问 `/api/admin/billing` 应返回 403 | 对照流水和余额，例如余额 100、一次扣 3，重复结算后仍为 97。检查失败释放及暂停账户拒付。见 `server/modules/billing/tests/billing.test.mjs`。`e2e/credits.spec.ts` 会连接本机配置的数据库并修改权限，仅限隔离测试库。 |

## 留证

按需执行如 `node --test server/modules/lab/tests/lab.test.mjs`、`python -m unittest discover -s scripts -p test_collect_month.py`、`npx playwright test e2e/dashboard.spec.ts`。记录命令、退出码、通过及跳过数和脱敏证据路径。

- **模拟测试**写明替代的行情、模型、接口或存储，以及覆盖的成功和失败分支。
- **真实业务全流程**单列实际实例、栈、数据日期与规模、操作到终态及回读、独立计算结果。部分真实时逐段标明。未执行写明原因、缺口和补验条件。跳过、本机通过或单股成功均不能证明目标环境批量流程通过。
