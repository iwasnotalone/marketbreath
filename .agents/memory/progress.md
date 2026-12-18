# 近期进度

## DEV-055 · Harness V4.3

TASK-5501：sa-0-eb6f1e78 复用与接手、sa-1-370bcc9b 索引、sa-2-77eb31c3 推进。TASK-5502：sa-3-07e327e3 选股 CI。TASK-5503：协调者[接手说明](../../docs/api/dev-055.md)。本地联合验证 lint、build、51/51、模拟选股浏览器 5/5 通过，check → finish 复用一次且 audit 通过。未验证远端 Actions、真实行情和付费模型。

## DEV-054 · Harness V4.2

TASK-5401：sa-0-c2e333e9 证据门禁、sa-1-285a486b 依赖边界，协调者补交易不变量并整合；sa-0-55c43530 审查发现 Windows 大小写/反斜杠绕过边界检查，修复后 sa-0-2238c6fa 与 sa-1-8c6b00be 复验通过。075a9e8 门禁 38/38，126 文件依赖扫描 0 违规。TASK-5402：协调者接入 audit 与门禁说明。零执行或全跳过的「绿」会被拒绝；边界与不变量门禁随 test:agents 进入 CI。每日选股浏览器流程本地验证 5/5 通过但未接入 CI（.github/workflows 属 DevOps 范围），需单独任务。未做真实行情与付费模型联调、未部署。

## DEV-053 · Harness V4.1

TASK-5301：sa-0-1e638bee 路由、sa-1-f1dd15b0 CLI；sa-0-682a969a 审查与 sa-1-fcf51600 验收发现文档和浏览器漏检，协调者修复，sa-0-7bce5a34 与 sa-1-d381c15d 复验通过。00df261 门禁 24/24。TASK-5302：协调者接入 npm 与[使用说明](../../docs/api/harness.md)。未测全量业务、未部署；后续按真实任务采集耗时与可得用量。下方每日选股的未提交说明为历史快照，相关实现已在 469734c。

## 2026-12-18 · 每日选股列表与点击排序

入选股票改为可横向滚动的指标表格，表头点击排序，默认按成交额从高到低；保留策略筛选、共振标记和展开详情。更新 e2e 用例与接口文档。`npm run build` 和 `npx playwright test e2e/daily-picks.spec.ts`（3 项）通过。未做真实行情与模型联调。改动未提交、未推送。

## DEV-052 研究聊天接入 LangChain

/root/model52 完成 DeepSeek bindTools，/root/tools52 完成 tool 和 ToolNode，主 Agent 集成中间件。/root/review52 发现取消时可能丢失已知用量，已修复并补回归。/root/qa52 模拟两轮工具对话等四项通过。Node 研究、图状态、计费测试 46 项通过。未做付费模型与真实行情联调，未部署。后续在平台测试账户核对实际用量。见[研究编排](../../docs/api/research-graph.md)。

## DEV-051 每日选股

[使用、验收与缺口](../../docs/api/daily-picks.md)。TASK-5101～5108 依次为 sa-0-38f68c4a 规则、sa-1-0e4e0e69 行情、sa-2-82077a82 API、sa-0-68424f96 页面、sa-1-da39c207 跟踪、sa-2-4f5c70e5 CLI、协调者路由与记录、sa-1-7b5444ba 双端QA；sa-0-15f6ad2f 独立审查，sa-0-914a9150 收窄采样分钟，sa-1-ce18f57d 修正开盘顺序和不可入场去重。 远端部署和盘中验证待办。

默认保留最近三条，旧记录移至[历史归档](history.md)。未解决事项保留在本页。云端登录与额度版本待核实，TASK-026 保留原状态。

## 2026-12-15 · DEV-050 · 精简开发流程

单 Agent 更新协作规则与 Skill，按需委派、增量验证、精简输出。仅调整开发指南和记忆，未测业务。DEV-049 远端 CI 已通过。
