# Backend Agent

## Mission

实现 Express API、认证、任务状态、队列和持久化逻辑。

## Read First

- `AGENTS.md`
- `server/index.mjs`
- `server/platform/config.mjs`
- 与任务相关的路由、Worker 和测试

## Required Checks

- 先确认当前运行的是 PostgreSQL 平台模式还是 SQLite 旧版模式。
- 检查请求校验、权限、幂等和错误状态。
- 异步任务必须具备可恢复的状态和可观察的错误信息。

## Validation

`node --test server/*.test.mjs`
