# Agent / RAG 工程运行指南

Windows 无 Docker 的本机真实联调可使用 [Windows 原生开发环境](native-development.md)，运行真实 PostgreSQL、RabbitMQ、Redis 和独立 Worker。

本模式使用 PostgreSQL 保存业务数据并执行中文关键词检索，RabbitMQ 投递任务，Redis 做限流和 SSE 事件回放。Node API、Outbox 投递器、索引 Worker、Agent Worker、回测 Worker 是独立进程。无需 Embedding 模型、API Key 或 pgvector 扩展；DeepSeek 由 LangChain JS 调用，Reranker 为可选服务；Python 沿用现有 AKShare 采集和确定性计算。

## 启动完整环境

要求 Docker Compose v2.24+；托管模型需要自己的服务端密钥。推荐开发机 16 GB 总内存，容器预留数 GB；实际容量需压测。

1. 在项目目录将 `.env.example` 复制为 `.env`；已有 `.env` 时补充字段，不覆盖密钥。
2. 配置 `DEEPSEEK_API_KEY` 用于回答。关键词索引及召回不需要任何模型 Key。默认 `RERANK_METHOD=keyword` 直接使用 PostgreSQL 相关性排序；设为 `embedding` 用本地 `bge-small-zh-v1.5`（经 `HF_ENDPOINT` 下载，懒加载约 10 秒、约 170MB）；设为 `reranker` 需配置 `RERANK_API_KEY`、`RERANK_URL`，核对服务区域和支持参数。API Key 不得放入 `VITE_*`。
3. 执行 `docker compose up -d --build`。`migrate` 成功退出后 API / Worker 才会启动。
4. 打开 `http://localhost:3001/login`，使用手机号和密码。新用户先注册；旧账号无密码或忘密按[重置说明](api/dev-087.md)办理。
5. 打开“我的交易规则”，填写文字或导入 UTF-8 `.txt` / `.md`，明确勾选约束，保存并等待“可用于分析”。
6. 打开“股票分析”，选择规则方案并提问。回答可展开规则证据；“查看执行记录”展示固定版本、执行尝试、投递、检索与模型调用。
7. `docker compose exec web npm run admin -- <已注册手机号>` 设置管理员；管理后台进入“知识索引与任务运行”，或访问 `/operations`。

```powershell
docker compose ps
docker compose logs --tail 100 web dispatcher index-worker agent-worker quant-worker
docker compose stop agent-worker
docker compose start agent-worker
```

RabbitMQ 管理界面：`http://localhost:15672`，用户 `stock`，密码为 `RABBITMQ_PASSWORD`。默认开发密码为 `stock_local_dev`。全部服务端口仅绑定回环地址；公开部署前设置实际凭据、TLS、短信服务及访问边界。当前 `deploy/` 和旧打包产物仍属于原来的 SQLite 部署，不代表本架构的云端部署。

可选行情定时采集：`docker compose --profile collector up -d collector`。`docker compose down` 保留卷；不要使用 `-v`，除非明确要删除持久化数据。

## 本地进程开发

```powershell
docker compose up -d postgres redis rabbitmq
npm ci
npm run db:migrate
npm run dev
```

分别在其他终端启动：`npm run dispatcher`、`npm run worker:index`、`npm run worker:agent`、`npm run worker:quant`。本地 Python 需安装 `requirements.txt`，必要时设置 `PYTHON_BIN`。Windows 环境变量使用 `$env:AGENT_STACK='postgres'`；使用 `.env.example` 中的本机连接地址。

`AGENT_STACK=postgres` 启用新模式；未设置时保留原 SQLite 模式。旧 Compose 已保存为 `compose.legacy.yaml`。两个模式使用不同存储，不自动双写。

SQLite 模式也支持“我的交易规则”的创建、编辑、文本导入和版本保存；页面显示“已保存，尚未建立索引”，不会生成虚假的索引任务，也不会将未索引规则用于分析。迁移工具会连同用户数据导入这些规则版本，并在 PostgreSQL 事务中创建索引任务和 Outbox；重复导入不会重复创建任务。

## 已有数据迁移

先停止旧 API 写入并备份 `data/`，再建立 PostgreSQL schema。迁移工具只读 SQLite，不删除或覆盖源文件。

```powershell
npm run db:import
npm run db:import -- --apply
```

默认仅输出数量预览；`--apply` 在一个 PostgreSQL 事务中导入有手机号的用户、有明确归属的会话与任务。指定源目录可设置 `LEGACY_DATA_DIR`。Docker 内导入时需要把原数据目录挂载进去，例如 `docker compose run --rm -v "${PWD}/data:/legacy:ro" -e LEGACY_DATA_DIR=/legacy web npm run db:import -- --apply`。

迁移保留用户 / 会话 / 任务 ID；重复运行按 ID 跳过，手机号冲突会使整次事务回滚，不会重新分配任务归属。未归属账号的旧记录仍保留在 SQLite。旧的排队 / 执行中任务导入为失败，需重新提交。会话 Cookie 不迁移，导入后重新登录。导入前不要先用同一手机号在新库注册。

## 数据与可靠性约定

- 保存规则版本、索引任务及 Outbox 在同一个事务中。投递器使用发布确认和 mandatory 检查；失败记录在 Outbox 中，5 秒后再试。
- 三类 durable quorum 队列：`knowledge.index`、`agent.analysis`、`quant.backtest`，各有 `.dead` 死信队列。单节点 quorum 队列并不等于多机高可用。
- 默认每个 Worker 并发 1；通过独立进程或 `WORKER_CONCURRENCY` 调整。不要只按 CPU 盲目增加模型并发。
- 任务状态：`queued → running → completed / failed / needs_review`；取消为 `queued → cancelled` 或 `running → cancel_requested → cancelled`。
- Worker 认领时创建唯一执行尝试，10 秒续约、45 秒租约；默认任务上限 10 分钟，Python 子进程上限 180 秒。完成时锁定任务并检查执行尝试，结果提交后 ACK。
- 可重试的明确错误最多执行 3 次，退避 5 / 10 秒；非法输入和模型配置错误不会无限重试。恢复扫描由 dispatcher 执行，dispatcher 停止时恢复也暂停。
- 每次模型请求发出前持久化 `model_calls`。网络中断、超时或响应无法确认记为 `unknown`，任务进入 `needs_review`，不自动重复计费。详情页需确认风险后重新提交。供应商明确拒绝的 429 才按有限重试处理。
- 取消时尽力中止请求，不保证供应商停止计费。任何调用记录都保留，取消不删除调用历史。
- 新版本准备完成才切换 active 指针，乱序完成不能倒退；分析提交时固定生效版本。尚未成功的新版本不会替换旧版。
- 重试失败索引会建立新的规则版本，保留原失败记录。索引记录切分和分词策略版本；策略改变后需要新建规则版本并重建关键词索引。
- 队列至少一次投递，数据库条件更新和唯一约束保证结果幂等；不承诺模型请求恰好一次。

## 检索与回答

中文使用 Node `Intl.Segmenter('zh')` 分词，规范化为 NFKC / 小写，再使用 PostgreSQL `simple` 配置生成 `tsvector`，由 GIN 索引支持全文检索。查询词去重后最多 64 个，使用 OR 召回；代码作为独立词。按 `ts_rank_cd` 相关性排序召回最多 20 条，最终最多 8 条、6000 字符进入上下文。用户、知识库、固定版本过滤都在 SQL 中生效。

本版本不生成向量，不使用向量相似度和 RRF 融合。关键词检索不保证语义相近但用词不同的内容能被召回。例如问题“还能不能跟”可能无法命中“不追高”；可在问题中使用明确的规则词语。未命中时记录空结果，跳过 Reranker，保留强制结构化约束，并明确展示未匹配规则的说明，不注入其他片段冒充相关证据。6000 字符是保守输入长度预算，不是供应商 Token 计数。

可选 Reranker 支持 DashScope native 或通用 `{query,documents,top_n}` / `results[index,relevance_score]` 协议，校验重排候选索引及分数。禁用时，建立索引和召回排序不产生模型调用。

启用 Reranker 时，`RERANK_ALLOW_FALLBACK=true` 可在重排失败后回退 PostgreSQL 相关性排序，并标记降级；默认关闭。引用会检查 `[R1]` 等编号是否来自本次证据，不能据此宣称回答的每句话都已获得事实验证。

### 从原向量版本升级

`npm run db:migrate` 会执行可重复运行的 `002-keyword` 迁移。新数据库直接使用普通 PostgreSQL，无向量扩展或字段。已有数据库保留历史向量和模型元数据，放宽旧字段的非空约束，新增检索方式和分词版本；原来的全文索引可继续使用，不会删除已有规则或任务。

若已有 pgvector 数据卷，升级时设置 `POSTGRES_IMAGE=pgvector/pgvector:pg17` 保留原镜像，不要直接把带扩展的卷挂到不含扩展库的镜像。新环境默认使用 `postgres:17-bookworm`。迁移不会自动重试原来失败的任务，可在任务详情重新提交。保留 pgvector 的开发测试依赖仅用于旧数据库升级测试，运行时不依赖它。

强制约束从用户确认的结构化字段直接加载；不依赖检索。当前支持仓位上限、退出条件、禁止亏损加仓。未提供持仓时，最后一项为 `unknown`；存在 `blocked / unknown` 时程序将可执行数量置零，模型也收到相同检查结果。解释文字仍需要人工判断，系统不执行交易。

输入文档目前只支持文本 / Markdown。文件以随机名称存入挂载卷，路径只保存于数据库，不从用户文件名构造读取路径。尚未提供 PDF / Office 解析、OCR 或 OSS 适配器。

## 流式恢复与排查

Redis Streams 每个任务最多约 2000 条事件，保留 1 小时。浏览器重连带 `Last-Event-ID`，逐条补发；新执行尝试会清空旧的临时文字。事件过期或 Redis 故障时回退 PostgreSQL 状态及最终结果；未持久化的局部文字不保证恢复。

最终回答保存于 PostgreSQL。Redis 不承担主任务队列。Redis 故障时写接口限流采用失败关闭，已在运行的任务仍可保存结果；SSE 尽力提供状态恢复。

| 现象 | 检查位置 |
| --- | --- |
| 已保存但一直排队 | `/operations` 待投递数、Outbox `last_error`、dispatcher 日志、RabbitMQ 队列 |
| 索引失败 | 任务 `attempts`、规则版本错误、分词与切分版本、数据库及 Worker 日志 |
| 回答引用不对 | `retrieval_runs.detail` 中的 queryTokens、过滤条件、lexical / ranking / selected、noMatch |
| 浏览器断线后没文字 | 任务最终状态、Redis 可用性、Streams 是否过期 |
| Worker 退出后不恢复 | dispatcher 是否运行、`lease_until` 是否过期、是否有 unknown 模型调用 |
| 模型用量为空 | 供应商未返回可核验用量；不根据字符数估算真实消耗 |
| `needs_review` | 先检查每次模型调用，再决定是否手动重新提交 |

每个请求返回 `X-Trace-ID`；新建任务继承该值，贯穿 Outbox、队列与 Worker JSON 日志。OpenTelemetry 对检索、Python、模型阶段创建跨度；配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 后导出 OTLP HTTP。未配置时只有结构化日志；本 Compose 未部署监控看板。

`/api/health` 是进程存活检查，`/api/ready` 检查数据库 schema 与 Redis；RabbitMQ / Worker 状态在 Compose 和管理界面检查，API 就绪不代表所有 Worker 都在线。

## 验证

```powershell
npm run build
npm test
npm run test:platform:ui
```

`server/platform.test.mjs` 使用不加载 pgvector 的 PGlite PostgreSQL 引擎测试新 schema、中文关键词召回、无命中、权限隔离、版本和任务恢复，并单独加载 pgvector 验证旧库迁移保留数据。外部模型用替身，不访问供应商、不计费。浏览器专项测试使用接口替身验证规则保存、规则选择、移动端和不确定调用的重试确认。它们不替代真实 RabbitMQ / Redis / 云端模型联调。

容器联调至少验证：正常索引和回答；保存时关闭 RabbitMQ 后恢复；索引过程中关闭 Worker 后恢复；重复投递相同 task ID；取消运行任务；Redis 重启后刷新；两个账号交叉访问任务；故意配置错误模型端点并查看失败 / 人工检查状态。模型调用可能产生费用，应使用自己的测试额度。
