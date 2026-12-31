# 变更日志

- 2026-12-31 DP9 日 K 按所指日期相对昨收显示涨跌幅，去掉开高低收等浮窗明细。构建及指标测试 2 项通过，原生 API 重启后健康 200。使用测试身份和真实快照验证桌面及手机宽度图表，未测真实触屏或线上环境。

- 2026-12-31 DP8。/root/change_ui 实现新旧列表涨跌幅列、颜色和排序，/root/change_data 保存新信号涨跌幅及只读补算历史值。/root/pctreview 静态审查通过，/root/pctqa 独立核对历史 94 条信号与快照一致。Python 9 项、Playwright 模拟 6 项和构建通过。主 Agent 使用测试身份与真实快照，在 1440 和 390 宽度核对参考价旁的涨跌幅与日 K，88 只股票升降序通过。原生 API 重启后健康 200，资源含新列。未实测真实账号或新批次采集，未部署线上。

- 2026-12-31 阿里云每日选股定向发布。比对 cloud089 入口、静态首页和依赖锁哈希，叠加 4787bec..24d888b 的每日选股前后端及脚本。隔离容器通过 API 与 AKShare 验证，停写备份后仅重建 web。原镜像标签 before-dp7，云端 releases/dp7-24d888b/rollback.sh 可切回原镜像。公网按网关内部 CA 校验页面、健康、前端资源及未登录 bars 401。错过定时窗口后手动补跑 12 月 31 日 close，4425 初筛，861 有效，腾讯资金榜，94 条信号、88 只股票，五策略均命中。生产 Node 回读 150 根日线，末日及价格一致。未验证真实账号登录与次日自动触发。

- 2026-12-31 每日选股选中行使用浅红底，名称和代码显示红色。构建及原生 API 重启成功，健康检查 200。Playwright 测试身份与真实快照在 1440 和 390 宽度等待颜色过渡完成后验证新旧行高亮切换，退出 0。未测实体手机。

- 2026-12-31 DP7。/root/sidechart 实现桌面常驻看图和手机上下布局，/root/pool3 实现含等号的 3 亿元门槛，主 Agent 集成均线与布林带、图例、提示及重启。/root/dp7review 独立审查无阻塞，/root/dp7qa 复核九组门槛及 127030 根日线指标一致。Python 36 项，Playwright 6 项模拟页面及 1 项指标，生产构建通过。独立 SQLite 库实网 now 使用腾讯资金榜回退，861 份快照最低 300279958 元，94 条信号共 88 只。测试身份与真实快照在 1440、390 宽度核对切股、MA 值、图表及列表，原生 API 健康检查 200。未覆盖真实登录、物理触屏、自动收盘或部署。沿用上一轮 Harness resume，全量 verify 留 CI。

- 2026-12-31 DP6 每日选股。/root/chart_ui 调整新旧列序和日 K 弹窗，/root/chart_api 增加已登录只读接口，/root/chart_data 读取指定入选股票的压缩快照。/root/chart_review 提示交易分可能重复，主 Agent 对照基线确认原 slice(3) 从交易分开始，新 slice(5) 保留原列。/root/chart_qa 独立验收 Node 14 项、Python 日线 5 项与真实库 4426 组批次股票。Python 相关共 13 项、构建及 Playwright 模拟 6 项通过，退出 0。主 Agent 核对最近三批 938 条信号，参考价均与末根收盘价相同。重启本机 PostgreSQL 模式 API 后健康和页面 200，未登录 bars 401。1440 和 390 宽度使用测试身份、隔离 Nest 模块及本地真实只读快照，确认前三列、弹窗、150 根行情、缩放和提示。旧 Harness 检查点仍 active，沿用 resume，计划含全量 verify 留 CI。未实测真实账号、物理触屏及线上环境。

- 2026-12-31 开发交付增加本地服务重启检查。原 API 已停止，npm run build 与 npm run native:up 退出 0。/api/health 和 /daily-picks 返回 200，选股脚本与构建文件一致，未登录访问 /api/daily-picks 返回 401。未改动线上服务。

- 2026-12-31 DP5 每日选股。登录 /daily-picks 后立即选股，综合、共振、单策略、历史批次可切换。/root/quant 实现五策略，/root/backend 实现调度与重试，/root/frontend 实现新旧展示与浏览器测试。主 Agent 集成 AKShare 取数、资金排名、筛选、持久化和评分。/root/review 发现并复核策略三无目标价无法退出、收盘缺数占用重试两项修复。/root/qa 独立复算真实快照和历史批次，复验新增回归。子任务独立上下文，继承模型。
  - Python 3.9 在 scripts 运行 unittest test_daily_follow test_daily_feed test_daily_pool test_daily_flow test_daily_picks test_pick_now test_daily_five，58 项通过。node --test server/modules/daily-picks/tests/daily-picks.test.mjs 11 项通过。npm run build 成功（构建块大小提示），npx playwright test e2e/daily-picks.spec.ts 桌面及移动模拟 6 项通过。均退出 0。Harness 归档旧失败任务，test_daily_pool 红灯已记录，finish 计划包含全量 npm run verify，按仓库要求全量留给 CI。
  - 真实 Node runDaily(now) → Python → AKShare → 独立 SQLite → list，12月31日 14:41:45 初筛4424只，有效1779只，五策略共191条，去重185只，回读一致。东财断连，腾讯备选。独立QA复算全部快照及排序键一致，旧批次读取322条。未跑真实登录浏览器全链路、东财成功路径、盘后定时触发、长期跟踪或部署。

- 2026-12-30 协作优化。/root/scope 实现初始改动隔离和失败检查点归档，/root/plan 实现角色与能力分级。/root/review 发现交易按钮降级风险，补充红绿用例并复审通过。/root/qa 在临时 Git 仓库真实运行 CLI，验证旧改动隔离、文档单人验收、计费及跨域升级。独立交付树用 Python 3.9 运行 harness finish 和 audit 通过，test:agents 97 过、1 项符号链接环境跳过。默认 Python 缺 requests。子任务继承模型，未测跨模型费用与 Token 节省率，未运行产品业务全流程。本次仅改开发工具。

- 2026-12-30 实时筛选修复。默认 Python 缺 requests，改为优先使用 PYTHON_BIN、再用 BREADTH_PYTHON_BIN。仅映射已知时段错误。回归先失败后 8 项通过，服务端类型检查通过，本机隔离 SQLite 实测返回午休提示。API 重启 ready，未验证盘中行情。

## 2026-12-30 AI 回测提交

修复 POST /api/research/backtests 在读取策略版本前要求完整快照导致的 400。保留普通策略校验顺序。新增用例先复现 Invalid input，再用隔离数据库及模拟入队验证等额固定预算、默认比例、跨用户访问、超额预算及伪造快照。ai-strategies 与 backtest-execution 共 7 项通过，typecheck:server 通过。未提交真实队列任务，待登录后验证 HTTP 202 及执行结果。

## DEV-095 对话绝对价位草稿
- 识别“最近三个月走势 180买入 220卖出 170止损”，按收盘确认、下一交易日开盘执行。未绑定标的先暂存，补码后允许保存。回测链接传递三个月区间。

## DEV-089 重复注册防假成功与提示不重叠（2026-12-28）

- 需求：注册前及提交后显著提示「已注册手机号请直接用原密码登录，重复注册不会设密或改密，无密码请联系管理员」，去除「注册申请已提交」假成功；修复全局 `header{height:96px}` 固定高度落到 `.signin-intro` 导致提示与手机号重叠。
- 涉及页面：登录、注册（注册前提示 + 提交后登录页状态提示）
- 截图：`artifacts/register-hint-desktop.png`、`artifacts/register-hint-mobile.png`、`artifacts/register-submitted-desktop.png`、`artifacts/register-submitted-mobile.png`
- 验收：`npm run build` 通过；`node --test server/password-flow.test.mjs server/auth-controller.test.mjs server/password-reset.test.mjs` 5/5、`node --test server/auth.test.mjs` 1/1（含重复注册返回 `{ok:true}` 且不改原密码的防枚举断言）；隔离 SQLite（3002、随机手机号）`npx playwright test e2e/auth.spec.ts` 1/1，桌面 1280 与移动 390 两宽度、注册前与提交后两状态均断言 `.signin-intro` 与手机号输入框无重叠。保留防枚举（后端 `register` 恒返回 `{ok:true}`、`ON CONFLICT DO NOTHING`），不公开号码是否存在、不改已有账户密码。未连现网 3001、未操作真实账号、未读凭据。不代表已部署。
- Git 范围：`c949309..HEAD`；回滚参考：`c949309`。
## DEV-090 AI 额度规则随部署生效

- 需求：默认每人每日 AI 任务由 100 次改为 10 次；管理员（role=admin）自动免除个人每日次数与单任务模型调用次数上限，不再依赖 request_exempt 特例，仍受全站每日提交上限、全局成本安全限额、暂停与超时保护；全局成本安全限额与单用户暂停保留。本地 PostgreSQL 与阿里云 SQLite 生产同规则；幂等迁移与 SQLite 计费账本。
- 涉及页面：用量与额度（管理后台）、AI 额度展示
- 验收：隔离回归测试覆盖第 11 次阻止、管理员超 10 次可用、重启不重置。不代表已部署。

## DEV-087 统一手机号密码登录（2026-12-28）

- 需求：开发生产双栈统一，废除模拟验证码与 OTP 绕过（含旧端点与脚本配置）；登录页显式注册设密，账户原密码改密并撤销旧会话；管理员本地隐藏输入重置（不落命令行、不做命令行明文），不按手机号认领或提权。
- TASK-8701 · 双栈认证与管理员重置（`d1f2efa`，后端 sa-0-c54f413e）
- TASK-8702 · 密码登录注册与账户改密（`5679afc`，前端 sa-1-d1addb9f）
- TASK-8704 · 迁移浏览器登录夹具（`8bac9d3`，夹具 local-fe527fdc）
- TASK-8705 · Compose 登录配置（`2430b95`，devops 附属提交）
- TASK-8706 · 脚本入口与重置接线（`d7a7822`，quant 附属提交）
- TASK-8703 · 登录配置与部署迁移（`d5c6269`，coordinator 集成）
- 涉及页面：登录、账户（注册、改密）
- 验收：`npm run verify` 全量绿（254 Node 项 253 通过 1 跳过、Python 211 项 OK 跳过 31）；四隔离 Nest 实例（SQLite 开发/生产、PostgreSQL 开发/生产，53741–53744）真实 HTTP + Playwright 桌面/390×844 各 2 次全过；`security.mjs` 四端防冒领/越权/CSRF/限速/并发改密/撤销全过；两栈真实 PTY 隐藏输入重置后登录 200。首轮 reviewer local-878bb2 / QA local-e60802 拒绝后修复退出缓存竞态、Node 断言移出 src、冷启动有界等待；复审 reviewer local-8b9f75 / QA local-fb7d50 通过。未执行 Docker 部署与迁移回退、未连 3001 现网、未调用付费模型。不代表已部署。
- Git 范围：`927caf1..87dafb4`；回滚参考：`927caf1`。
## DEV-086 后端清理：删除 Agent 转发壳、迁移 spec/compiler、修正嵌套测试发现（2026-12-26）

- 需求：删除 7 个 Agent 纯转发壳并把调用者迁到 server/agent TS，迁移 ai-strategy-spec/compiler 到严格 TS，修正 npm test 嵌套测试发现
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：typecheck:server、typecheck、lint、test:agents（91 项 90 通过 1 跳过）全绿；node --test 264 项 260 通过、3 环境失败（auth 冷启动超时、lab 快照根 safe-delete 拦截、lab 沙箱隔离不可用，均与迁移无关）、1 跳过；npm run build 通过。7 壳删除干净、无残留 import、glob 正确覆盖根与嵌套测试。独立 review 判「有条件通过」（A–F 全通过，仅报文档旧路径，已修 harness.md/README.md，AGENTS.md 受保护未改）、QA 判「通过」（搬迁测试隔离 72/72 全绿）。不代表已部署，未调真实付费模型、未跑浏览器 e2e、未做真实行情联调。
- Git 范围：`927caf1082..d668b4a7f3`；回滚参考：`927caf1082`。
- 缺口：AGENTS.md 第 39 行「按任务找代码」表仍引用旧路径，该文件受保护需用户授权后更新；strategy-flow.test.mjs 留在 server/ 根（ai-strategies 路由 HTTP 流程集成测试，非图测试）。

## DEV-084 研究记忆与任务执行迁移（2026-12-26）

- 需求：迁移平台消费调度与研究接口，保留双栈原契约和隔离
- TASK-8401 · compact 与 worker 严格类型迁移（`38382a0c59`）
- TASK-8404 · 平台队列调度迁移（`092b7ca159`）
- TASK-8403 · 反向与形态研究原生接管（`a8affe3cac`）
- TASK-8402 · 研究记忆与召回原生接管（`6168ce690e`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/compact.test.mjs、server/worker.test.mjs、server/dispatcher.test.mjs、server/reverse-study.test.mjs、server/shape-pool.test.mjs、server/study-controller.test.mjs、server/research-memory.test.mjs、server/recall.test.mjs、server/research-context.test.mjs、server/memory-controller.test.mjs 全绿；typecheck:server 与 typecheck 均 exit 0。全量 server 262 通过、3 环境失败（auth 并跑时序、lab 快照根 safe-delete 预算、Windows 沙箱，均与本次迁移无关）、1 跳过。不代表已部署，真实 RabbitMQ/PG/Python worker 联调按隔离夹具约束未执行。
- Git 范围：`71352cc042..6168ce690e`；回滚参考：`71352cc042`。

## DEV-083 项目级 pstack（离线）

- 入口 `.agents/README.md` → `.agents/pstack/README.md`；Harness start/resume 提示，check/finish/audit 校验所选引用，不自动执行第三方工具。无业务 UI 或部署变更。
- 2bd22cb..3e25b1f；TASK-8301/8302/8303/8304 均 DONE。主规格与夹具补单摘要不同，自动日志拒绝合批，人工核对补记，未改队列证据。8303 reviewer sa-0-cce293d8 / QA sa-1-91532781；其余分工、失败修复、90 通过 1 跳过及未测范围见 docs/api/dev-083.md。
- 回退见 docs/decisions/DEV-083.md。保留原 TASK-8207 已审查的导航修正，不影响独立迁移树。

## DEV-081 认证与会话原生 Nest 迁移（2026-12-25）

- 需求：移除双栈认证旧路由，复用已有密码服务，保留写保护与会话契约
- TASK-8101 · 认证会话控制器和存储（`f98526053c`）
- TASK-8103 · 密码服务类型契约（`a82364c2c0`）
- TASK-8102 · 认证回归接线（`e3bee5dbbf`）
- TASK-8104 · 认证验收记录（`b8da1ec73f`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/auth-controller.test.mjs、node --test server/auth.test.mjs、node --test server/auth-service.test.mjs、node --test server/pg-password.test.mjs、node --test server/platform.test.mjs、node --test server/strategy-flow.test.mjs、npm run lint。不代表已部署。
- Git 范围：`308f0b1239..b8da1ec73f`；回滚参考：`308f0b1239`。

## DEV-080 计费核心与知识库分层（2026-12-25）

- 需求：计费核心类型化与持久化分离，双栈知识库和草稿原生控制器，保持权限与事务
- TASK-8001 · 计费核心类型化（`8b1fb6983e`）
- TASK-8002 · 知识库双栈迁移（`dd5e3cfb5e`）
- TASK-8003 · 知识草稿迁移（`1e0fd31ec5`）
- TASK-8004 · 回归与兼容性（`4f1e2547ab`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/billing.test.mjs、node --test server/billing-integration.test.mjs、node --test server/knowledge-controller.test.mjs、node --test server/platform.test.mjs、node --test server/knowledge-draft.test.mjs、node --test server/knowledge-http.test.mjs、node --test server/request-quota.test.mjs。不代表已部署。
- Git 范围：`598109f197..4f1e2547ab`；回滚参考：`598109f197`。

## DEV-079 原生运营与计费控制器（2026-12-25）

- 需求：移除运营层旧路由，拆分计费与反馈，保留权限和双栈行为
- TASK-7901 · 计费 API（`16786216b7`）
- TASK-7902 · 反馈 API（`03e8d8a995`）
- TASK-7903 · 管理 API（`d2ef27e444`）
- TASK-7904 · 每日选股 API（`5443550331`）
- TASK-7905 · 运行时接线（`7245f2787a`）
- TASK-7906 · 记录分层与验证（`150fdc4479`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/billing-integration.test.mjs、node --test server/feedback-controller.test.mjs、node --test server/admin-controller.test.mjs、node --test server/daily-picks.test.mjs、node --test server/http-bootstrap.test.mjs、node --test server/operations-http.test.mjs、npm run lint。不代表已部署。
- Git 范围：`1ccbf63b69..150fdc4479`；回滚参考：`1ccbf63b69`。

## DEV-078 Agent 核心独立化与全量迁移清单（2026-12-25）

- 需求：研究及草稿图与工具模型独立为严格 TS，保留既有行为和旧入口兼容，建立跨批次迁移验收
- TASK-7801 · 研究图与编排（`9a45e501b9`）
- TASK-7802 · 工具注册与调用节点（`1416701819`）
- TASK-7803 · 模型协议（`688d992213`）
- TASK-7804 · 工具预算与中间件（`b57519d95c`）
- TASK-7805 · 草稿图迁移（`52c0e2a935`）
- TASK-7806 · 统一 Agent 入口和类型契约（`c71d565ca4`）
- TASK-7807 · 后续全量迁移交付边界（`05c9252fde`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/agent-graph.test.mjs、node --test server/agent-tools.test.mjs、node --test server/agent-node.test.mjs、node --test server/agent-model.test.mjs、node --test server/graph-state.test.mjs、node --test server/strategy-graph.test.mjs、node --test server/agent-boundary.test.mjs、node --test server/strategy-flow.test.mjs、npm run lint。不代表已部署。
- Git 范围：`49ca1669c6..05c9252fde`；回滚参考：`49ca1669c6`。

## DEV-077 后端模块化主干与业务迁移（2026-12-25）

- 需求：Nest 接管唯一 HTTP 入口，分离业务与持久化，保持双栈契约与交易规则，保留原启动命令
- TASK-7701 · HTTP 适配与依赖锁定（`7ff9e8c038`）
- TASK-7702 · 广度模块（`76007032d8`）
- TASK-7703 · 双栈认证服务（`d6df42261f`）
- TASK-7704 · 策略版本模块（`7f114a6a75`）
- TASK-7705 · 研究上下文与仓储（`c5a2cbe654`）
- TASK-7706 · Nest 应用主干与各业务域装配（`3bce03ce6f`）
- TASK-7707 · 运行契约与剩余迁移台账（`79d997a2bf`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；npm run lint、node --test server/breadth-module.test.mjs、node --test server/auth-service.test.mjs、node --test server/pg-password.test.mjs、node --test server/version-service.test.mjs、node --test server/strategy-flow.test.mjs、node --test server/research-context.test.mjs、node --test server/http-bootstrap.test.mjs、node --test server/auth.test.mjs。不代表已部署。
- Git 范围：`fd228198e4..79d997a2bf`；回滚参考：`fd228198e4`。

## DEV-076 低内存全栈升级（2026-12-25）

- 需求：独立候选栈可回退，保留核心组件和原账号，先验收再切换
- TASK-7601 · PostgreSQL 密码登录（`86737ca864`）
- TASK-7602 · 串行多队列消费者（`c7a704e388`）
- TASK-7603 · 独立低内存编排（`8314cb8fc8`）
- TASK-7604 · 离线迁移（`ef0c640e96`）
- TASK-7605 · 全栈交付说明（`0e32153890`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/pg-password.test.mjs、node --test server/compact.test.mjs、npm run lint、node --test scripts/import-compact.test.mjs。不代表已部署。
- Git 范围：`839282bd9f..0e32153890`；回滚参考：`839282bd9f`。

## DEV-075 NestJS 与 TypeScript 渐进迁移（2026-12-25）

- 需求：策略草稿服务接入 Nest 独立上下文，不新开端口，不改变业务和模型调用
- TASK-7501 · Nest 基础依赖与决策（`793fbd39a1`）
- TASK-7502 · 类型化策略应用服务（`8a408b5a4d`）
- TASK-7503 · 兼容性与交付（`790c29ffcb`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；npm run lint、node --test server/draft-service.test.mjs、node --test server/strategy-flow.test.mjs。不代表已部署。
- Git 范围：`38e19b3ad4..790c29ffcb`；回滚参考：`38e19b3ad4`。


## DEV-074 策略研究工作流第一阶段（2026-12-25）

- 需求：对话策略接入共享 LangGraph 工作流，保留显式审批，不增加模型次数
- TASK-7401 · 研究图和离线评测（`c61644f963`）
- TASK-7402 · 共享草稿入口和回归（`86fd99861a`）
- TASK-7403 · 研究架构与阶段验收（`569a24f418`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/strategy-graph.test.mjs、node --test server/strategy-flow.test.mjs、npm run lint。不代表已部署。
- Git 范围：`672196d792..569a24f418`；回滚参考：`672196d792`。

## DEV-073 架构治理（2026-12-25）

- 需求：低风险小改单人验证并保留版本记录，其余任务独立验收
- TASK-7301 · 架构治理和回归测试（`812426c983`）
- TASK-7302 · 分级协作与使用说明（`9e8f8f3ee6`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test scripts/agent-architecture.test.mjs、npm run lint。不代表已部署。
- Git 范围：`5e382cdd98..9e8f8f3ee6`；回滚参考：`5e382cdd98`。

## DEV-072 AI 对话（2026-12-23）

- 需求：合并股票分析与策略编写，极简对话，策略失败解释并追问
- TASK-7201 · 极简对话与历史抽屉（`54f93f4497`）
- TASK-7202 · 对话策略草稿与补问（`f3b8b5f21d`）
- TASK-7203 · 导航与策略版本入口（`281e2b602b`）
- TASK-7204 · 缺失条件和规则校验反馈（`9371ac562f`）
- TASK-7205 · AI Elements 对话组件（`75ae56a332`）
- TASK-7206 · 新对话交互测试和旧契约更新（`a3bc8b0969`）
- TASK-7207 · 链接兼容和依赖及验收（`498b724b88`）
- 涉及页面：AccountPage、AiStrategyPage、AnalysisPage、KnowledgePage、StrategiesPage、应用入口、共享组件
- 截图：[ui72-after.png](docs/api/ui72-after.png)、[ui72-before.png](docs/api/ui72-before.png)
- 验收：队列验证通过；npm run lint、node --test server/strategy-guidance.test.mjs。不代表已部署。
- Git 范围：`f8b15f4960..498b724b88`；回滚参考：`f8b15f4960`。

## DEV-071 全站输入焦点（2026-12-23）

- 需求：统一普通和组合输入框的单层焦点，保留键盘提示
- TASK-7101 · 统一表单和组合框单层焦点（`e26e121ffa`）
- TASK-7102 · 聚焦交互回归（`d3f409df0c`）
- TASK-7103 · 记录全站输入框焦点测试（`5619815d8e`）
- 涉及页面：共享组件
- 截图：[ui71-after.png](docs/api/ui71-after.png)、[ui71-before.png](docs/api/ui71-before.png)
- 验收：队列验证通过；npm run lint。不代表已部署。
- Git 范围：`d3cac0eabf..5619815d8e`；回滚参考：`d3cac0eabf`。

## DEV-070 股票分析输入框单层聚焦（2026-12-23）

- 需求：聊天输入框点击后只显示一层焦点边框
- TASK-7001 · 聊天输入框取消重复焦点环（`28cea7fa51`）
- 股票分析 `/analysis`：点击聊天框后仅保留外层 1px 红色边框。预览端 1440/390px 明暗主题四组点击测试通过。
- 截图：[修改前](docs/api/ui70-before.png) / [修改后](docs/api/ui70-after.png)
- 验收：队列验证通过；npm run lint。不代表已部署。
- Git 范围：`656f7ebe64..28cea7fa51`；回滚参考：`656f7ebe64`。

## DEV-069 指定管理员次数豁免（2026-12-23）

- 需求：只对指定管理员解除按次模式的个人每日和单任务模型次数限制
- TASK-6901 · 按账号管理 AI 次数豁免（`23f2a549bd`）
- TASK-6902 · 显示不限个人次数状态（`a766bcd3ba`）
- TASK-6903 · 记录豁免范围与回退方法（`153167fa87`）
- 涉及页面：共享组件
- 截图：无已入库截图
- 验收：队列验证通过；node --test server/request-quota.test.mjs、npm run lint。不代表已部署。
- Git 范围：`0a34ee35aa..153167fa87`；回滚参考：`0a34ee35aa`。

## DEV-068 页面间距巡检（2026-12-23）

- 需求：逐页核对电脑与手机端内边距及操作间隔
- TASK-6801 · 研究与回测操作区间距（`a572753656`）
- TASK-6802 · 账号、知识库与管理表单间距（`71e71fecee`）
- TASK-6803 · 公共操作组与移动端留白（`45709fa03b`）
- TASK-6804 · 记录页面巡检结果（`aee2355825`）
- [逐页检查表](docs/api/dev-068.md)：16 个入口 × 2 个视口；预览回归 16 项通过。调整回测日期控件、账户卡片、后台按钮组与手机底栏留白。
- 截图：[ui68-after.png](docs/api/ui68-after.png)、[ui68-before.png](docs/api/ui68-before.png)
- 验收：队列验证通过；npm run lint。不代表已部署。
- Git 范围：`0c4dab4e3a..aee2355825`；回滚参考：`0c4dab4e3a`。

## DEV-067 小改快速通道（2026-12-23）

- 需求：低风险小改单人验证并保留版本记录，其余任务独立验收
- TASK-6701 · 小改快速通道和回归测试（`421b54e45b`）
- TASK-6702 · 分级协作与使用说明（`5347a51dec`）
- 涉及页面：未检测到直接页面改动
- 截图：无已入库截图
- 验收：队列验证通过；node --test scripts/agent-quick.test.mjs、npm run lint。不代表已部署。
- Git 范围：`05a931344d..5347a51dec`；回滚参考：`05a931344d`。

## DEV-066 红色主题（2026-12-23）

- 需求：全站明暗主题切换为红色且保留行情语义色
- TASK-6601 · 红色导航、主按钮和焦点（`d68795eba3`）
- TASK-6602 · 页面品牌与选中状态统一红色（`34951a3350`）
- TASK-6603 · 双端主题截图与追溯（`8c8ef13d3f`）
- 涉及页面：共享组件
- 截图：[ui66-after.png](docs/api/ui66-after.png)、[ui66-before.png](docs/api/ui66-before.png)、[ui66-dark.png](docs/api/ui66-dark.png)
- 验收：队列验证通过；npm run lint。不代表已部署。
- Git 范围：`759b9dc6fe..8c8ef13d3f`；回滚参考：`759b9dc6fe`。

## DEV-065 自动变更记录（2026-12-23）

- 需求：按版本自动记录需求、改动、页面、截图、验收、提交和回滚点
- TASK-6501 · 自动生成版本记录（`5213a7f425`）
- TASK-6502 · 补录前端重构并更新交付规范（`b02c25f7ca`）
- 涉及页面：未检测到直接页面改动
- [使用说明](docs/api/dev-065.md)：最后一项集成时生成，重复执行不会新增相同版本。下方 DEV-064 附前后对比图。
- 专项测试 5 项通过；全量验证未通过：量化实验室沙箱返回 503，原主分支也能复现。
- 验收：队列验证通过；node --test scripts/agent-changelog.test.mjs、npm run lint。不代表已部署。
- Git 范围：`928b508c6a..b02c25f7ca`；回滚参考：`928b508c6a`。

## DEV-064 · 全站组件重构（2026-12-23）

- **市场广度首页**：点击「每日明细」列名排序，再次点击切换升降序。排序只影响表格，不改变图表或源数据。统计口径可在页底展开查看。
- **手机导航**：按 Esc 可关闭菜单，焦点回到菜单按钮。宽表格仍可左右滑动。
- **全站控件**：统一按钮、输入框和表格样式，覆盖股票分析、每日选股、知识库、量化研究室、AI 策略、策略管理、回测、登录、账户、反馈、后台管理及运行状态页。行情统计口径和交易规则不变。

**截图对比**：桌面端 [改版前](docs/api/ui64-before.png) / [改版后](docs/api/ui64-after.png) · 手机端 [改版前](docs/api/ui64-mobile-before.png) / [改版后](docs/api/ui64-mobile-after.png)

**当时验收**：浏览器模拟数据测试 18 项通过，真实联调测试 2 项跳过。本地 3001 端口已验证，未推送远端。

**提交范围**：`5a52a53..928b508`，包括范围说明 `c7a1933`、依赖配置 `980d7b8`、共享控件 `cb9a0a5`、导航 `d9706b8`、页面迁移 `3e7b927` 和验收记录 `928b508`。

**回退**：改版前基线为 `5a52a53`。回退前请先备份未提交的修改，避免覆盖本地工作。
