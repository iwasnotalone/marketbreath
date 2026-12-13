# Delegation Protocol

## Before Starting

协调 Agent 创建任务文件，填写唯一 ID、目标、角色、依赖、读取范围、写入范围、验收条件和验证命令。

## Scheduling

- `PLANNED` 表示已规划。依赖完成且文件可用时可以直接领取进入 RUNNING。
- `READY` 表示可以开始。
- `RUNNING` 表示已有 Agent 执行。
- 只有依赖任务为 `DONE` 时才可进入 `READY`。
- 写入范围重叠的任务必须串行。

## Failure Recovery

失败任务保留 `FAILED` 状态和错误摘要。协调 Agent 先判断是否可以重试，再决定修订任务、转交其他角色或标记为阻塞。

## Completion

Agent 必须提交交接报告。协调 Agent 验证文件范围和测试结果后，才将任务标记为 `REVIEW`。
