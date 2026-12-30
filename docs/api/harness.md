# Harness V4.3 · 本地开发助手

见 [V4.3 自动接手、复用和队列推进](dev-055.md)。检查点终态后不能直接再次 finish；要绑定最终提交，请在 start 之后、finish 之前提交。若已结束才发现证据过期，应走独立队列重新验证目标提交，不能复用旧结果。

在已安装依赖的可信 Git 工作树根目录运行。只读讨论不启动。每个工作树一次一个任务，标题不写密钥或用户数据。新任务必须在编辑前启动。开始时已有且保持原状的未提交修改不参与新任务分级。旧文件随后变化时按整个文件重新纳入，仍需人工区分同文件内的修改。基线不能隔离依赖或运行环境，有冲突时用独立工作树。

`start` 和 `resume` 的 `team` 行给出[人员与模型建议](../../.agents/README.md#按任务分配模型与上下文)。开工前按标题预估，改动后按真实文件复核。主 Agent 执行调度，CLI 不调用模型。验证命令由影响分析独立决定，单人执行也要完成对应测试。

同一任务继续用 `resume`。若旧任务已失败且确认要切换工作，执行 `npm run -s harness -- start --replace "新任务标题"` 归档失败检查点。旧任务的失败记录不算通过。旧格式检查点继续按原范围核对。

```sh
npm run -s harness -- start "调整每日选股展示"
# 修改代码后直接执行，无需先 check
npm run -s harness -- finish
npm run -s harness -- audit   # 只读核对上次 finish 的证据是否仍有效
```

中断后用 `npm run -s harness -- resume` 查看标题、分支、状态与当前计划，结合 `git status -sb` 查看文件。`stale` 表示快照已变。可选 `check` 做中途验证；`finish` 仅在满足 V4.3 复用条件时省去重复验证，`finish --fresh` 总是重新验证。失败后修复再 finish。分支不符先切回，基线必须仍是 HEAD 的祖先。空改动不会完成。强制终止留下 `.runtime/harness/lock` 时先确认无进程运行，再手动移走锁目录；放弃任务先归档检查点。

## 验收证据与门禁（V4.2）

`finish` 与 `audit` 要求每项验证命令真正执行了测试，零执行的「绿」会被拒绝：

- Node `--test` / `npm run test:agents` 从 TAP 的 `pass` 计数判定，空或全跳过不通过。
- Python `unittest` 从 `Ran N tests … OK` 减去 `skipped=` 判定，空发现不通过。
- Playwright 从 `N passed` 判定。
- `audit` 只读核对：已完成状态、分支、HEAD、文件与指纹、命令结果与日志摘要完全一致；finish 后再有提交、改文件、删日志或篡改检查点都会报错，必须重新 finish。旧检查点没有日志摘要时需重新验证。

自动门禁按真实改动注入，不增加命令：改动 `src/` 或 `server/` 的 JS/TS 时运行依赖边界检查；涉及每日选股时运行交易不变量。`npm run verify` 已包含这两类时不再重复。

- 依赖边界（`scripts/agent-boundaries.mjs`）：`src/` 不得引用 `server/` 或 Node 内置模块，`server/` 不得引用 `src/`；覆盖相对嵌套、重导出、动态 import、`require`、`import =` 与 `import type`，路径和层名大小写、反斜杠均归一化。现有 `server/modules/strategy/tests/ai-performance.test.mjs → ../../../../src/ai-performance.ts` 是唯一精确豁免。
- 交易不变量（`scripts/agent-invariants.test.mjs`）：每日选股拒绝未来报价、14:30 校验报价分钟、T+1 双触点、盘中不可见当日收盘价。逐条断言，空跑或跳过不成立。

## 范围与限制

标题只提示入口与风险，不执行标题中的文本。无文件时预估偏保守；实际按基线以来的提交、暂存、工作区和未跟踪文件重算。S 通常是文档，M 单模块，L 敏感、跨模块或未知，XL 至少三个非文档模块。纯文档检查各层差异和新增文件空白；选股、广度、AI、鉴权计费、协作按映射选测，未知路径用 `npm run verify`，不等于全量浏览器测试。

`.runtime/harness/checkpoint.json` 保存当前任务、指纹、命令结果、验证耗时 durationMs 和含等待的 elapsedMs；日志只留每条命令末尾 64 KiB。下一任务会覆盖，需比较时先归档。有实际统计才给 finish 追加 `--tokens 数字`，未知为 null，不估算节省率。仅本机恢复，不自动提交、推送、部署或替代 V3 独立审查及队列。验证期间文件变化会拒绝完成。

边界与不变量随 `npm run test:agents` 进入 `npm run verify`。CI 配置在安装 Chromium 后运行每日选股模拟接口浏览器回归及离线任务看板。真实行情与付费模型另行验收。
