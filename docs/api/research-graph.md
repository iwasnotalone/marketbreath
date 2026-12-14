# 股票分析工具执行器

入口：PostgreSQL 平台的 `server/platform/pipeline.mjs` 在 `agentTools` 开启时调用 `runAgent`。不改变 SQLite、普通问答、AI 实验室或回测执行器。

默认 `RESEARCH_AGENT_ENGINE=langgraph`。在部署环境按锁文件执行 `npm ci`，再滚动更新 Agent Worker。回退时将 Worker 环境设为 `RESEARCH_AGENT_ENGINE=legacy` 并重启对应 Worker；未知值在模型调用前拒绝。运行失败不会自动用另一引擎重放。两者共享节点逻辑，回退只切换编排层。

`START → model → tools → model`；没有工具请求时直接结束。最多 7 轮模型、8 次工具调用预算（无效或缓存请求亦占用）。历史、调用记录和计数在图状态中，缓存仅当次有效。工具节点串行处理，沿用参数校验、约束检查、取消记录与任务级持久化。没有图检查点或多智能体调度。

回归：`node --test server/agent*.test.mjs`，使用模型替身比较调用轨迹。部署后可在测试账户分别验证闲聊、需取数的问题和取消，核对执行记录、额度与任务状态。
