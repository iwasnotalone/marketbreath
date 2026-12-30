# 分级开发

非 S 任务按 [项目内 pstack](pstack/README.md) 读取 Harness 推荐的参考文档，按阶段应用到现有任务，不另起队列。

**M+ 必读：[架构治理与验收](../docs/api/dev-073.md)**。由 Agent 随现有流程审查；S 级 quick 不变。

S 仅限[低风险小改](../docs/api/dev-067.md)：单 Agent，不写规格、不入队、不另建工作树、不派 reviewer 或 QA。只暂存自己的修改，运行 `npm run -s harness -- quick "标题"`，核对并暂存自动生成的日志后仅提交本次文件。

局部、低风险的 M 由一人实现、自查 Diff、运行相关测试。跨模块、复杂或高风险工作由主 Agent 拆分并委派，另做独立审查和 QA。L 前往 V3 规格交付，XL 加做高风险专项门禁。验证范围与人员分工分别判断。

### 按任务分配模型与上下文

1. 主 Agent 读取 Harness 的 `team` 建议，结合需求判断风险。开工时按标题预估，范围明确后用 `resume` 复核。主 Agent 负责澄清影响结果的歧义、接口、失败行为、写入边界和最终决策。单人能完成的小改直接做。若实际涉及权限、计费、成交结算、资金、未来数据或破坏性迁移，即使只改一行也升级。分级不能绕开已有业务测试。
2. 需要委派时先查询当前环境可选模型，同一轮复用结果。优先用经济档做定向查找、确定性修改和按清单验收，用标准编程档做模块实现、普通审查，用强推理档做复杂设计、高风险实现或独立审查。按可用性选择，缺档回退继承，记录实际使用情况。调低推理强度不等于切换模型。Harness 只生成建议，主 Agent 负责实际调用工具。
3. 每个子任务只发一份简短说明。可直接使用下方模板，无需重复建规格。独立上下文，按需补读。执行者发现契约冲突、需扩大写入范围或连续两次同因失败，带证据交回主 Agent 决策。仅重派阻塞部分，避免全部重跑。

```text
编号 / 角色 / 目标
独占写入文件 / 必要只读依赖 / 前置任务
确定的接口与业务约束 / 禁止变更项
验收样例与命令 / 失败升级条件
返回修改路径、退出码、关键失败证据、未测项
```

4. 任务说明通常控制在 500–1200 Token 以内，返回摘要约 300–500 Token 以内，能更短就更短。完整日志保留本地，只转发失败片段。相同代码、依赖和环境下复用有效证据，返工只复查变化及相关风险。独立验收仍需实际执行。安全、正确性及必要上下文优先。
5. 以检查点的耗时、测试结果和实际委派记录复盘。平台提供完整用量时用 `--tokens N` 记录含子任务的实测总量，未提供则留空。对比同等级任务的耗时、Token、返工及漏检，避免将预算当成实耗。

每次开发从根目录 [CHANGELOG.md](../CHANGELOG.md) 追溯。DEV-编号 的最后一项 integrate 后核对自动条目，补充实际操作路径、结果、未测范围和 UI 前后截图，单独提交日志再交付。见 [记录协议](../docs/api/dev-065.md)。

V5 开发入口：在任务树运行 `npm run -s harness -- start "任务标题"`，按 skills 输出执行仓库根 `.agents/protocols/superpowers.md` 对应条目；关键业务先 red 后实现，修复需 diagnose，交接前 finish。不重复建队列或计划。

接手已有开发时先执行 `npm run -s agents -- next`，进入本人任务工作树后若有未结束检查点，执行 `npm run -s harness` 自动恢复。集成后按下一项提示继续已授权范围，失败有界返工，不能代替独立验收。见 [V4.3](../docs/api/dev-055.md)。

默认由 Agent 在干净工作树用 `npm run -s harness -- start "任务"` 获取入口，改完用 `npm run -s harness -- finish` 自动选测，`audit` 只读核对上次证据。中断用 `resume`，不要求用户操作。只读不启动；复杂任务沿用 V3，已有等价验证时不重复叠加。见 [Harness 边界](../docs/api/harness.md)。

跨会话先看[当前进度和工作记录](memory/progress.md)，按[根目录接手流程](../AGENTS.md)恢复。单模块开发也要更新共享进度。

复杂或跨模块任务按根指南分工，按需查阅协调职责和架构。按 protocols/ 拆分和验收，角色职责见 roles/，允许的范围和推荐命令以 roles.json 为准。

## 实际委派与独立验收

1. 复杂或跨模块开发必须用 `spawn_agent` 创建具有独立上下文的子 Agent。按前端、后端、量化等实际涉及的模块分别委派，明确任务编号、文件归属、依赖和验收条件。无依赖且写入范围互斥的任务优先并行，受并发限制时分批执行。
2. 实现完成后，主 Agent 另行创建两名未参与该功能实现的子 Agent，分别担任 reviewer 和 QA。reviewer 核查实际改动与接口契约，QA 按验收条件独立验证，分开记录模拟测试和真实业务流程的结果、跳过项及原因。
3. 主 Agent 核对交接证据，解决冲突，完成集成、最终验证、提交和推送。交付时列出实际创建的子 Agent 标识、分工、改动文件、审查结论、验证命令与结果、未验证项。
4. 环境无法创建子 Agent 时，明确告知用户原因、实际执行方式和未完成的独立检查。禁止将读取角色描述、队列记录或单 Agent 自检表述为多 Agent 协作。

## V3 规格交付

按 [DEV-049 样例](../specs/dev-049.yaml)编写新规格。每项验收条件至少由一个任务覆盖，任务编号全局唯一。导入保存规格摘要和哈希。命令示例中的标识替换成实际子 Agent，交接文字替换成实际证据。CLI 管理状态与验证，主 Agent 负责创建子 Agent、核实身份、检查结果。

```powershell
npm run agents -- plan specs/dev-049.yaml
npm run agents -- ready
npm run agents -- brief TASK-4902
npm run agents -- assign TASK-4902 /root/backend
npm run agents -- worktree TASK-4902
# 在输出的工作树中安装依赖、实施修改。主 Agent 核对范围并在任务分支提交。
npm run agents -- handoff TASK-4902 "变更说明及验证结果"
npm run agents -- verify TASK-4902 reviewer /root/review pass "审查范围与结论"
npm run agents -- verify TASK-4902 qa /root/check pass "复现步骤、结果、未测项"
npm run agents -- integrate TASK-4902
npm run agents -- rate TASK-4902 4 "验收反馈" --tokens 1200 --cost-usd 0.12
npm run agents -- report TASK-4902
npm run agents -- dashboard
```

协调命令都在主目录执行。只验证受信任的代码。工作树从 HEAD 创建，未提交内容不会复制。验证子进程注入独立 PORT 和 DATA_DIR，手动启动时根据 workspace.env 设置。共享数据库、外部服务需单独配置。端口只在分配时探空。

审查或 QA 拒绝使用 fail 并附原因。QA pass 触发实际命令，详见 [validationCommand](../scripts/agent-git.mjs)。失败后运行 `npm run agents -- rework TASK-4902 "原因"`，保留工作树和历史事件。目标分支前进时先刷新基线，再在工作树变基、解决冲突、重新交接和验收。集成要求主仓库干净、目标未变且能快进，推送由主 Agent 负责。

评分 1 至 5。费用和 token 按任务累计，手工填报，缺省未知。重新运行 dashboard 更新 .runtime/agents/dashboard.html。报告和任务数据留在本机。

CI 执行 npm run verify（开发工具 ESLint、TypeScript、构建、协调器、契约、[离线评测](../evals/README.md)、Node 和 Python 测试），另跑 npm run test:board。需要 Chromium。npm run verify:ui 还需要本机完整广度缓存。评测报告位于 artifacts/evals/report.json。

## V2 旧队列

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
