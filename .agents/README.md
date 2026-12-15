# 多 Agent 开发

跨会话先看[当前进度和工作记录](memory/progress.md)，按[根目录接手流程](../AGENTS.md)恢复。单模块开发也要更新共享进度。

主 Agent 先读根目录 AGENTS.md、roles/coordinator.md 和 memory/architecture.md。按 protocols/ 拆分和验收，角色职责见 roles/，允许的范围和推荐命令以 roles.json 为准。

## 实际委派与独立验收

1. 跨模块开发必须用 `spawn_agent` 创建具有独立上下文的子 Agent。按前端、后端、量化等实际涉及的模块分别委派，明确任务编号、文件归属、依赖和验收条件。无依赖且写入范围互斥的任务优先并行，受并发限制时分批执行。
2. 实现完成后，主 Agent 另行创建两名未参与该功能实现的子 Agent，分别担任 reviewer 和 QA。reviewer 核查实际改动与接口契约，QA 按验收条件独立验证，分开记录模拟测试和真实业务流程的结果、跳过项及原因。
3. 主 Agent 核对交接证据，解决冲突，完成集成、最终验证、提交和推送。交付时列出实际创建的子 Agent 标识、分工、改动文件、审查结论、验证命令与结果、未验证项。
4. 环境无法创建子 Agent 时，明确告知用户原因、实际执行方式和未完成的独立检查。禁止将读取角色描述、队列记录或单 Agent 自检表述为多 Agent 协作。

## 建立队列

运行 `npm run agents -- status` 初始化本地目录。按 templates/task.json 在 .runtime/agents/tasks/ 建立同名 JSON 文件，使用唯一编号，初始状态 PLANNED。例如 TASK-001.json 可以写成

```json
{
  "id":"TASK-001","title":"检查广度口径","role":"reviewer",
  "objective":"核对平盘家数是否计入有效覆盖","status":"PLANNED",
  "dependencies":[],"readScope":["scripts/collect_month.py"],"writeScope":[],
  "acceptance":["指出 total 和 covered 的计算位置并核对差异"],
  "validation":["检查采集代码和测试断言"]
}
```

写入范围逐个列出相对仓库根目录的文件，用正斜杠，不填通配符。只读任务填空数组。后续任务用 dependencies 引用前序编号。编辑计划时暂停调度，状态只用 transition 更新。

## 分配与交接

```powershell
npm run agents -- validate
npm run agents -- ready
npm run agents -- transition TASK-001 RUNNING
npm run agents -- brief TASK-001
```

ready 按编号文本顺序列出本轮可并行的 PLANNED 和 READY 任务，依赖必须全部 DONE。领取时复查文件占用，直到退出 RUNNING、REVIEW、VERIFYING 才释放。并发转换遇到 EEXIST 时重新查看 status 后重试。

主 Agent 按可用并发数领取，将 brief 输出交给对应子 Agent。协调器 CLI 只管理本地任务队列，不会启动 Agent 或执行验证。主 Agent 核对实际 diff 和验收证据。交接报告存入 .runtime/agents/reports/，以下备注按实际证据填写。

```powershell
npm run agents -- transition TASK-001 REVIEW "交接报告路径"
npm run agents -- transition TASK-001 VERIFYING "审查结论"
npm run agents -- transition TASK-001 DONE "验收结果和验证依据"
```

## 恢复

新会话运行 status 和 validate，核对 git status、任务文件、报告与 .runtime/agents/events.jsonl。任务文件为准，异常退出可能导致最后一条事件缺失。确认没有进程正在更新后才可移除遗留的空目录 transition.lock。确认旧执行者已停止后再重新分配。

```powershell
npm run agents -- transition TASK-002 FAILED "测试失败，见运行记录"
npm run agents -- transition TASK-002 READY
npm run agents -- transition TASK-002 RUNNING
```

执行、审查和验证阶段均可转 FAILED 或 BLOCKED，必须附原因。解除后经 READY 再领取，领取次数自动累加。DONE 为终态，后续修订另建任务。运行记录仅保存在本机，不随 Git 同步。测试使用 AGENT_RUNTIME 指定独立目录，运行 npm run test:agents 验证。
