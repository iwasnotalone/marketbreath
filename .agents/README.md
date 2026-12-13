# Multi-Agent Development

## Create A Task

复制 `.agents/templates/task.json` 到 `.runtime/agents/tasks/TASK-001.json`，填写目标、角色、依赖、写入范围、验收条件和验证命令。运行态目录已经被 Git 忽略。

## Inspect The Queue

```powershell
npm run agents -- validate
npm run agents -- ready
```

`ready` 只列出所有依赖已处于 `DONE` 的任务。

## Record A Transition

```powershell
npm run agents -- transition TASK-001 RUNNING
npm run agents -- transition TASK-001 REVIEW
npm run agents -- transition TASK-001 DONE
```

状态变化会追加到 `.runtime/agents/events.jsonl`。失败任务应先进入 `FAILED`，记录 `lastError`，修复任务或依赖后再重新执行。

## Completion Rule

协调 Agent 汇总交接报告，检查写入范围，运行验证命令，完成 Reviewer 审查后才把任务标记为 `DONE`。
