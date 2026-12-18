# 近期进度

## 2026-12-18 · 每日选股列表与点击排序

入选股票改为可横向滚动的指标表格，表头点击排序，默认按成交额从高到低；保留策略筛选、共振标记和展开详情。更新 e2e 用例与接口文档。`npm run build` 和 `npx playwright test e2e/daily-picks.spec.ts`（3 项）通过。未做真实行情与模型联调。改动未提交、未推送。

## DEV-052 研究聊天接入 LangChain

/root/model52 完成 DeepSeek bindTools，/root/tools52 完成 tool 和 ToolNode，主 Agent 集成中间件。/root/review52 发现取消时可能丢失已知用量，已修复并补回归。/root/qa52 模拟两轮工具对话等四项通过。Node 研究、图状态、计费测试 46 项通过。未做付费模型与真实行情联调，未部署。后续在平台测试账户核对实际用量。见[研究编排](../../docs/api/research-graph.md)。

## DEV-051 每日选股

[使用、验收与缺口](../../docs/api/daily-picks.md)。TASK-5101～5108 依次为 sa-0-38f68c4a 规则、sa-1-0e4e0e69 行情、sa-2-82077a82 API、sa-0-68424f96 页面、sa-1-da39c207 跟踪、sa-2-4f5c70e5 CLI、协调者路由与记录、sa-1-7b5444ba 双端QA；sa-0-15f6ad2f 独立审查，sa-0-914a9150 收窄采样分钟，sa-1-ce18f57d 修正开盘顺序和不可入场去重。 远端部署和盘中验证待办。

默认保留最近三条，旧记录移至[历史归档](history.md)。未解决事项保留在本页。云端登录与额度版本待核实，TASK-026 保留原状态。

## 2026-12-15 · DEV-050 · 精简开发流程

单 Agent 更新协作规则与 Skill，按需委派、增量验证、精简输出。仅调整开发指南和记忆，未测业务。DEV-049 远端 CI 已通过。
