# Architecture Memory

## 每日选股

DailyPicksPage → server/daily-picks.mjs → scripts/daily_picks.py，行情 daily_feed、规则 daily_rules、回放 daily_follow。两种认证共用，启用方法见 docs/api/daily-picks.md。

## 开发工具

specs → scripts/agent-plan.mjs → agent-coordinator.mjs → agent-git.mjs。任务、事件、评分和离线看板保存在 AGENT_RUNTIME，默认 .runtime/agents。角色与权限见 .agents/roles.json。contracts 与 evals 调用实际模型输出解析器和 Python 行情运行时，由 .github/workflows/verify.yml 执行离线验证。协调器不参与应用运行时研究。操作见[协作手册](../README.md)。

## Project Entrypoints

- React and TypeScript enter through `src/main.tsx`.
- Express enters through `server/index.mjs`.
- Python collection and research workers live under `scripts/`.

## Research tool orchestration

PostgreSQL analysis with `agentTools` calls `runAgent` → LangGraph model/tools nodes by default. `RESEARCH_AGENT_ENGINE=legacy` selects the loop before execution. See [boundaries and rollback](../../docs/api/research-graph.md).

## Backend Modes

- `AGENT_STACK=postgres` enables the platform implementation under `server/platform/`.
- Without it, the SQLite implementation remains active.
- A task touching research, storage, login or queues must identify its mode before editing.

## Execution boundaries

`server/modules/lab/`（LabModule 原生 Nest 控制器 + lab.service.mjs）→ `scripts/lab_runner.py` → `lab_isolation.py`：白名单副本二次校验，Windows AppContainer / Linux bwrap，隔离失败拒绝。普通胜率报告 `scripts/win_rate_backtest.py` 并列返回原触达与 `win_execution.py` 连续账本，非 AI 策略或多资产引擎。

## P1 能力

- `server/platform/observability.mjs`：`GET /api/admin/agent-metrics`（管理员、1/7/30 天、脱敏聚合）。
- `server/platform/graph-state.mjs` + `research-memory.mjs`：LangGraph 节点级显式快照、`/api/research/memory`。
- `scripts/win_optimization.py`：普通回测 `optimization` 字段（前 70% 选参、后 30% 验证）。
- `src/components/MarketRegime.tsx` + `market-regime.ts`：市场广度页规则分类。

## Domain Notes

- Breadth history uses the current Shanghai and Shenzhen A-share universe for historical backfill and has survivor bias.
- `covered` includes up, down and flat records. `total` is the sum of up and down in the current breadth payload.
- Excluded records and actual trading dates must remain visible in validation.
