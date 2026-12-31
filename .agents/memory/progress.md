# 近期进度

- 2026-12-31 DP9 日 K 悬浮提示精简为日期和涨跌幅，已重启本机，未部署阿里云。

- 2026-12-31 DP8 每日选股增加今日涨跌幅，已重启本机并验证，阿里云仍为 DP7。旧快照只读补算，未重新采集。见 CHANGELOG。

- 2026-12-31 阿里云 SQLite 生产已定向部署每日选股至 24d888b，沿用 cloud089 其他业务和原数据卷，未上线主线其他模块。镜像 market-breadth-web:dp7-24d888b，备份与回滚脚本在云端 releases/dp7-24d888b。重建时使用已发布镜像，宿主机旧源码不可直接 --build。公网资源及收盘批次回读通过。自动时点、用户登录未实测。

- 2026-12-31 每日选股当前行改为红色高亮。本机已重启，桌面和手机宽度切换股票验证通过。未部署。

- 2026-12-31 DP7 每日选股统一成交额 ≥3 亿元，历史保留。桌面右侧日 K 面板支持连续切股，手机上下排列，MA10/20/60 和 BOLL(20,2) 按快照计算。原生 API 已重启。独立库实网扫描有效 861 只，94 条信号，88 只入选。未部署，详见 CHANGELOG。

- 2026-12-31 DP6 每日选股名称及代码可打开批次日 K，参考价和成交额移到第 2、3 列。原生 API 已重启并检查。真实快照回放、测试身份下桌面和手机图表联调通过，未使用真实账号，未上线。验证见 CHANGELOG。

- 2026-12-31 已将每次开发后重启本地应用并验证写入 AGENTS.md。DP5 本机重新构建，原生 PostgreSQL 模式 API 已恢复至 3001，健康检查及新版选股资源通过。今日定时窗口已过，未补跑，未验证真实定时触发。

- 2026-12-31 DP5 每日选股升级。五策略替换旧规则，保留旧批次。AKShare 实时榜单与腾讯快照、前复权日线，盘中立即选股，收盘 15:15 自动，未成功 15:30 重试。Python 58、Node 11、浏览器模拟 6 和构建通过。独立副本 14:41 实盘采样 1779 份，185 只 191 条，东财断连走腾讯。未部署，待 CI 全量与真实收盘调度验收。见 CHANGELOG 和 docs/api/daily-picks.md。

- 2026-12-31 主线统一。纳入 DEV-093、DEV-090、pstack、自适应分工、策略、选股及项目规范。/root/business 核对历史工作树，/root/boundary 移动价格契约测试并修复 SQLite 重复预占及超时，/root/review 复现并发与遗留预占，/root/qa 隔离验收 30 项通过。构建、选股浏览器模拟 5 项、领域 45 项、Agent 99 项（符号链接跳过 1）、最终计费与边界等 39 项、服务端类型检查均退出 0。SQLite 两项回归先失败后通过，合并前无 Harness red 记录，finish 退出 1。未部署，未跑真实 PG、模型、迁移及全量 CI。部署前核对 004 对现值 100 的影响。以下为历史记录。

- 2026-12-30 pstack 十项能力接入 Harness。执行规则见 .agents/protocols/superpowers.md，业务操作与验收见 business-checks.md。/root/business 编写手册，/root/review 查出引用校验与交付顺序问题并复核修复，/root/qa 验证 11 项路由测试及五类任务。主 Agent 在 ce0ec5c 隔离基线执行 finish（92 通过）及 audit，退出码均为 0。本机 e8f8f7f 使用项目 Python 后 98 通过、1 失败（退出码 1），已有 price-chat.test.mjs:3 跨层引用待单独处理。仅验收开发工具，后续具体业务任务需按手册实测。

- 2026-12-30 自适应开发分工已接入 Harness。新任务在修改前 start，范围明确后 resume，按 team 建议与实际风险分工。旧失败检查点可显式归档，详见 docs/api/harness.md。

- 2026-12-30 实时筛选已复用行情 Python，午休提示已验证，待交易时段复测。

- AI 回测提交修复（2026-12-30）：先解析用户策略版本，再校验完整快照。专项测试 7 项和服务端类型检查通过，待登录平台实测。详见 CHANGELOG。

- DEV-093（集成树 1c80e04，未推送）：后端领域归位与原生研究入口。49 个根目录测试归入 modules/<域>/tests 或 server/tests，跨域集成归 server/tests；PG 研究路由与 /api/ready 由 pg.controller/ready.controller 原生接管，删除 platform/routes.mjs；实验室改 LabModule 原生控制器，业务/存储/运行时/沙箱拆分；chat-models/chat-context/stock-scope/strategy-schema/strategy-guidance/draft-service/data/intraday 迁入严格 TS 模块；删除 9 个兼容转发壳（auth、ai-backtest、ai-strategies、backtest-market-data、knowledge-drafts、password、strategies、reverse-study、shape-pool），迁移 contracts/evals 的 lab.mjs 旧导入与 scripts/agent-impact 测试路径。验证：node 272（270 过、1 环境失败=Windows 真实沙箱隔离不可用、1 跳过）、test:agents 90、test:contracts 15、test:platform 13、python 211、typecheck:server/client 均 exit 0；lint 仅 contracts/login-layout.test.mjs 3 项 no-undef（基线既有）。**未做独立 reviewer/QA 子 Agent**：本次 delegate_task 委派额度 2 已用于 PG/Lab 实现者，协调者内联完成策略/广度/测试搬迁，未按 hermes chat --oneshot 后备补审。主仓 main 未快进，等待独立验收或用户确认。未合 42f6af0 额度分支。
- DEV-090：AI 额度规则随部署生效。普通用户每日 10 次（原 100），管理员按 role 自动免除个人次数与单任务调用次数上限，去 request_exempt 特例；本地 PG 与阿里云 SQLite 生产同规则（新增 SQLite 计费账本），保留全局成本安全限额与暂停；幂等迁移 004、CHANGELOG、隔离回归（第 11 次阻止/管理员超 10 次/重启不重置）。见 docs/api/dev-090.md、docs/decisions/DEV-090.md。未部署、未跑平台 UI e2e。

- DEV-087：双栈统一密码登录、注册、改密与本地重置。操作及独立验收边界见 docs/api/dev-087.md；不涉及部署。
- DEV-084 已完成（集成树 5f113d7，未推送）。TASK-8401/8402/8403/8404 全部 DONE：compact/worker、调度器、反向/形态、记忆/召回四个域严格 TS + 原生 Nest 迁移，均经独立实现者+审查者+QA（各自独立 hermes chat --oneshot 真进程）三身份验收 pass。专项测试全绿、typecheck:server 与 client typecheck 均 exit 0。全量 server 262 通过、3 环境失败（auth 并跑时序、lab 快照根 safe-delete 预算、Windows 沙箱，均与迁移无关）、1 跳过。真实 RabbitMQ/PG/Python worker 联调按隔离夹具约束未执行。详见 CHANGELOG 与 specs/dev-084.yaml。
- 已核实 server/platform/compact.mjs 是 RabbitMQ 跨队列串行消费者（非研究上下文文本裁剪），平台研究上下文在 server/modules/research/context.service.ts，旧版裁剪在 chat-context.mjs。
- DEV-086：删除 7 个 Agent 纯转发壳并把调用者迁到 server/agent TS；ai-strategy-spec/compiler 迁到严格 TS；测试搬到 server/agent/tests/ 与 server/modules/strategy/tests/，修正 npm test 嵌套发现。见 docs/api/dev-086.md。未动 ai-strategies/ai-backtest 业务逻辑（DEV-082 另有迁移）。
- dev-085.yaml（本地 SQLite 研究仓储、平台嵌入重排严格 TS）已建规格待 plan，为下一批迁移切片。

- DEV-083：项目内离线 pstack 推荐与交付引用检查，见 docs/api/dev-083.md。与 DEV-082 的业务迁移独立。

- DEV-081：认证和会话迁移到原生 Nest 模块；专项通过，研究室两项环境失败已与基线对照，详见 docs/api/dev-081.md。

- DEV-079：管理、每日选股、计费 API、反馈迁入 Nest 控制器，补充 TASK-7907 管理测试接线。见 docs/api/dev-079.md。

- DEV-078：Agent 核心实现迁移到 server/agent，后续控制器、分层及 TS 迁移清单见 docs/api/dev-078.md。

- DEV-077：Nest 主入口、广度控制器、认证和策略及研究分层；兼容路由与后续任务见 docs/api/dev-077.md。非全量 TS 迁移。


- DEV-076：低内存候选部署、旧库副本导入和串行消费者；仅离线验证，线上切换条件见 docs/api/dev-076.md。

- DEV-075：首个 Nest 独立上下文与 TypeScript 草稿服务，离线 37 项通过；详见 docs/api/dev-075.md。其他模块仍使用原架构。


- DEV-074：TASK-7401/7402 对话策略草稿接入 LangGraph，36 项离线测试通过；TASK-7403 记录边界与后续计划，见 docs/api/dev-074.md。未做线上模型联调。

DEV-073：TASK-7302 补齐[架构治理、部署矩阵与债务台账](../../docs/api/dev-073.md)及[决策记录](../../docs/decisions/DEV-073.md)。门禁实现与回归归 TASK-7301，待集成验收。

DEV-072：7201 sa-0-9fd985fc 对话，7202 sa-1-21acae73 草稿，7203 sa-2-90baca12 导航，7204 sa-3-3e78ff9a 规则反馈，7205–7207 协调者组件、回归、入口。见 docs/api/dev-072.md。

DEV-071：7101 公共焦点、7102 sa-0-95ed653d 浏览器回归、7103 记录。预览 94 次焦点验证见 docs/api/dev-071.md。

DEV-069：6901/6903 协调者计费与文档，6902 sa-0-63caf13c 额度提示。按次模式指定管理员豁免，21 项计费相关测试通过，见 docs/api/dev-069.md。

DEV-068：6801 sa-0-b54f0018 研究回测、6802 sa-1-f636f41c 账号管理、6803/6804 协调者公共间距和双端检查。32 组预览与测试口径见 docs/api/dev-068.md。

DEV-067：TASK-6702 记录 S/M/L/XL 分级、quick 拒绝条件及交付步骤，见[小改快速通道](../../docs/api/dev-067.md)。

DEV-066 红色主题：6601 sa-0-95ea46fd 公共控件与导航，6602/6603 协调者页面强调色和截图。54366 预览 390/1440 明暗四组无横向溢出，主色 #e60012，涨跌色独立。截图 docs/api/ui66-*.png。

DEV-065：版本日志挂接 V3 集成，TASK-6501 协调实现，6502 sa-0-ce27b62e 补录 DEV-064，见 docs/api/dev-065.md。

DEV-064 全站组件迁移：6401/6405 协调，6402 sa-0-ddc26a96 控件，6403 sa-1-62c33ee9 导航，6404 sa-2-57faf49c 页面。验收见 docs/api/dev-064.md。

DEV-063：V5 按需技能、故障诊断、关键业务红绿证据、运行环境探测。6301 sa-0-95b34938，6302 sa-1-3692cbb4，6303/6304 协调接入和说明。见 docs/api/dev-063.md。

## DEV-062 盘中广度连接回退

TASK-6201 sa-0-1cba1456 分时网络回退，6202 协调记录。直连 ECONNRESET，3001 返回 503；本机代理可取得通过 normalizeIntraday 的真实快照。配置见 docs/api/dev-062.md。

## DEV-061 广度拖动和采集环境

TASK-6101 sa-0-8c0b9f83 保留图表实例，6102 sa-1-b3e65833 独立解释器，6103 协调验收。浏览器接 3001 真实分时拖动，修复前 234→230 即停，预览 234→192→135→86，近 7 日恢复正常。见 docs/api/dev-061.md。

## DEV-060 联动图顺序

TASK-6001（sa-0-3d116735）每日涨跌家数与图例置顶，中证全指移至下方，保留坐标轴和同步滑块。构建通过。TASK-6002 协调记录；本地验收对照 artifacts/dev060-before.png 与 dev060-after.png，并核对近 7 日切换。

## DEV-059 市场广度

TASK-5901 移除市场环境卡片及专用过滤，保留分时、日线和明细。TASK-5902（sa-0-f4f3c218）更新页面回归，验收重点为无卡片、区间切换与当日补点。

## DEV-058 每日涨跌家数

TASK-5801 sa-0-19751efd 快照校验，5803 sa-1-d42765d4 浏览器用例，独立审查 sa-0-88ed67ef、QA sa-1-f7477603。5802 协调接入：仅展示层补当日，正式日线优先。构建及固定快照浏览器 3/3 通过，未验证真实交易时段或部署。

## DEV-057 · [知识库语义重排](../../docs/api/dev-057.md)

TASK-5701 sa-0-393c553b 本地重排模块，TASK-5702 sa-0-88a831a0 检索三分支，协调者补观测与枚举校验，TASK-5703 依赖与文档。本地 bge-small-zh-v1.5 spike 通过（约 10 秒加载、170MB、镜像直连）；相关 Node 测试 21/21 通过。未部署、未验证生产真实模型内存峰值。

## DEV-056 · [研究记忆与观测](../../docs/api/dev-056.md)

TASK-5601 sa-0-c0509eb7 记忆、sa-1-eb274e0b 统计、协调者建表与评价；TASK-5602 sa-2-58f9e815 面板、sa-3-10f8ea8f 记忆与评价；TASK-5603 sa-4-084cef93 浏览器回归；TASK-5604 协调者记录。联合工作树本地构建通过，相关 Node 48 项及模拟浏览器 5+4 项通过；未部署、未调用付费模型。提交和队列状态以本机实际记录为准。

## DEV-055 · Harness V4.3

TASK-5501 追加：sa-0-e9a00c85 直接依赖提示，sa-1-d830b0b0 跨工作树接手；协调者限制检查点字段并补下一步。TASK-5504 更新指南。真实队列识别到已完成检查点的 HEAD 偏差，索引与接手测试 10 通过、1 项符号链接测试因 Windows 权限跳过。仅本地交付。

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
