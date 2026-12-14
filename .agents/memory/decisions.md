# Decisions

SQLite 生产账号由服务器终端设置手机号与密码，使用 scrypt 加盐存储。按原手机号保留用户 ID，重设后旧会话失效。禁止公开认领旧账号。

## 0013 研究工具编排

使用 LangGraph JS 显式表达模型与工具循环，保留 legacy 以便回退。共用校验与计费入口，失败不切换引擎重放，避免重复调用。图状态仅限一次执行，不替代平台任务存储。npm 清单与锁文件交由协调者维护。

## 0014 P0 隔离与净成交

模型脚本不再仅依赖 Python 内部限制；先校验只读副本再隔离启动，无环境不执行。普通回测不覆盖原统计，另算连续资金，避免旧报告与新口径混比。见 [P0](../../docs/api/p0.md)。

## 0012 股票清单与成交额榜

coverage 提供当前快照全部可用股票，symbols 保留实际读取记录。成交额筛选从新浪最新榜单获取真实排名，独立于普通 20 个手选标的额度。缓存顺序不能代替排名。

## 0011 联网回测

研究方案展示联网标的和日期，用户确认后由服务端下载并校验，按方案隔离快照。生成的脚本从该快照读数，支持复核，避免研究间更新冲突。计算上限从 60 秒提高到 300 秒。单次取数 180 秒、最多 20 个标的，以限制单次请求耗时。

## 0010 研究室入口

按用户要求移除案例反推与以形选股界面，保留 /analysis?lab=reverse 链接兼容书签，直接显示 AI 实验室。

## 0009 研究指数行情

沪深 300、中证全指使用 .CSI 区分指数与股票。兼容既有沪深 300 脚本的 000300，保留 000985 的股票语义。指数与股票共同绑定数据快照，更新后需重新确认研究方案。

## 0008 脚本输出额度

长脚本触及常规 2000 Token 上限，生成脚本使用独立额度。默认次数模式下脚本上限为 8000，保留已有自定义上限和成本模式预算。继续按任务预留和实时设置中较小的值限制输出。

## 0007 DeepSeek V4 Pro

默认使用 deepseek-v4-pro，保留显式选择的其他提供商。关闭 V4 Pro 思考模式以保留正文输出预算并兼容现有工具调用历史。脚本遇到输出上限或编译错误时由用户在原方案重试，避免自动重复计费。

## 0001 Role And Task Artifacts

- Role definitions live in `.agents/roles/`.
- Machine-readable routing metadata lives in `.agents/roles.json`.
- Runtime task state belongs under `.runtime/agents/` and is ignored by Git.
- Sub Agents do not commit or push. The Coordinator owns integration and delivery.

## 0002 AI Strategy Page Step Wizard

- `AiStrategyPage` 由四段平铺改成分步向导：描述 / 检查规则 / 回测设置 / 回测结果，一次只渲染当前步骤。
- 步骤就绪由数据决定：draft 解锁步骤 2，version 解锁步骤 3，jobId 解锁步骤 4；`?version=` 深链落在步骤 3，`?job=` 落在步骤 4。
- 保存版本后自动进入步骤 3；规则编辑与 JSON 高级模式留在步骤 2。
- 样式类名是跨任务契约：`.ai-steps/.ai-step/.ai-flow/.ai-step-body/.ai-rail/.ai-examples/.ai-advanced`，前端与样式任务分别写入不同文件，不共享文件所有权。
- 费用与交易规则收进 `.ai-advanced` 折叠，标的、区间、初始资金、买入预算常驻可见。
- 结论：e2e 需要显式跳步。`e2e/ai-strategy.spec.ts` 增加 `goStep(page,n)` 辅助，断言与 `AI_LIVE_TEST` 语义不变，`?version=` 类用例（预算/资产/图表）无需改动。

## 0003 Mobile Bottom Tab Bar

- 移动端（≤720px）导航改为固定底部标签栏：4 个主入口（股票分析 / 市场广度 / 策略回测 / AI 策略编写）+「更多」，取代原先顶部横向滚动 tabs。
- 沿用同一个 `<nav className="app-nav">` 容器与 DOM 顺序，保证 `e2e/admin.spec.ts` 在 390px 下仍能点到「股票分析」且 `.app-nav a` 首个文案不变。
- 次要入口（我的策略 / 我的知识库 / 用户反馈 / 个人中心 / 管理后台）加 `is-secondary`，移动端隐藏，改由「更多」上滑面板承载；面板仅在展开时渲染，避免同名链接在 DOM 中出现两份导致 Playwright 严格模式冲突。
- 底部栏与 `.shell` 都按 `env(safe-area-inset-bottom)` 留白；桌面（≥721px）导航样式与结构不变。

## 0004 Reverse study

- `/analysis?lab=reverse` 使用已登录研究入口；`POST /api/research/reverse-study` 复用两种模式鉴权。
- 观察日收盘计算五项量价特征；同股历史对照标签区间互不重叠、严格早于最早观察日。按后续有效日线收盘分组，不以收益选邻居。
- 结果只作探索，不代表独立样本外验证；讨论写入新对话草稿，不自动调用模型。

## 0005 Intraday breadth panel

- 市场广度首页的盘中分时与 AKShare 历史日线分离；每日涨跌家数卡片不被盘中快照覆盖。
- 盘中接口读取恢恢量化当日快照，剔除 ST，仅计有成交股票；有缺分钟则断线，不补零、不插值、不保存成历史数据。
- `lunch_break` 映射为 `break`；已观察到上游上午最后一条记录时间为 11:30:20。实时状态受采样新鲜度和上游有效期约束；收盘前 3 分钟无采样则标记过期，而非正常收盘。失败返回 503，不退回历史日线。

## 0005 Shape Pool (以形选股)

- 入口复用 `/analysis?lab=reverse`，不新增顶层导航；扫描走 `POST /api/research/shape-pool`，与反向研究同样复用两套鉴权和每账号限流。
- 只读 `data/cache/sina_*/daily` 本地快照 + `universe.json`，按 `reference` 链式复权；不引入新的在线数据源，缺失即剔除，绝不填补。
- 原型停牌会让整窗失效：**只能把窗口缩短到缺口之后**并在 `warnings` 说明，禁止左移窗口或补数据；缩短后不足 30 日直接报错。
- 响应新增 `requestedDays`（用户请求）与 `days`（实际窗口），后端校验两者自洽，前端在标题处显示 `100→79 日`。
- `logic` 模式只返回满足箱体条件的候选；`path` 模式按归一化路径距离排序，不做触碰/漂移硬过滤。
- 相似分仅用于排序和展示，不能表述为预测能力或胜率。
- AI 只允许返回白名单内的条件建议，且必须经用户确认才应用；「生成策略草稿」只预填描述，不自动调用模型或回测。

## 0006 AI 量化实验室（D1）

- 入口 `/analysis?lab=reverse` 第三个页签「AI 实验室」。**界面上不允许出现任何参数控件**（select / number input），用户只打字；参数与口径只存在于 AI 推理和方案文本里。这条由 e2e/lab.spec.ts 持续守住。
- 模型每轮只允许两种输出：追问（≤2 问）或研究方案；两者都不含代码。方案出现代码即拒。
- **代码绝不自动执行**：`confirm` 写入方案记录里的 `confirmed` 字段，`script` 只落库不执行，`run` 执行前重算代码哈希与数据快照并与方案绑定值比对。未确认时 `/run` 返回 409，数据层就不可能执行。
- 沙箱（`scripts/lab_runner.py`）独立进程 + AST 白名单 + 网络禁用 + 60 秒超时 + 1MB 输出上限；只允许 `data/` 下白名单文件，路径逃逸拒绝。静态检查不是沙箱，两者都做。
- `load_bars` 复权口径是 `signalClose = close / factor`（缓存里是后复权因子），与 `agent_tools` 的 `factor/latest` 不同；写错会静默改变全部收益，runner 已按行交叉校验。
- 模型返回的脚本入库前用 Python `compile()` 预检语法；截断的脚本直接 502，不允许进入版本记录。
- 失败一律如实返回：沙箱报错原文展示，不补值、不换示例数据、不显示「完成」。
