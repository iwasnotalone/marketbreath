# Windows 原生开发环境

本方案在项目 `.runtime/` 目录运行真实 PostgreSQL、RabbitMQ 和 Redis，不依赖 Docker / WSL，不安装系统服务，不修改全局 PATH。

发行版本：PostgreSQL 17.7（EDB Windows binaries）、RabbitMQ 4.1.8、Erlang/OTP 27.3.4.6。Redis 使用 redis-windows 项目的 Redis 8.12.2 Cygwin 社区移植版，不是 Redis 官方 Windows 发行包；本机开发验证使用此版本，部署继续使用 Compose 中的 Linux Redis。

## 初始化与启动

在 `market-breadth` 目录执行：

```powershell
python scripts/setup-native.py
node scripts/native-env.mjs
powershell -ExecutionPolicy Bypass -File scripts/native.ps1 up
```

首次下载约 550 MB。Erlang、RabbitMQ 和 Redis 下载会校验 GitHub Release 提供的 SHA-256；全部下载记录本地摘要，存于 `.runtime/downloads/manifest.json`。PostgreSQL 来自 EDB 官方 HTTPS 下载域名，Redis 来自该移植项目的 GitHub Release。

`native-env.mjs` 读取原 `.env` 中的模型配置，生成 `.env.native.local`，将数据库与队列连接指向本机，并禁用 Reranker。原 `.env` 不被覆盖。随机凭据保存在 `.runtime/credentials.json`，不要提交或共享这两个文件。

现有 3001 端口被占用时，启动脚本不会自动停止旧 API；可先使用 `-ApiPort 3002` 联调，再停止旧 API 并切换端口。开发和生产均使用手机号密码，旧账号见[管理员本地重置](api/dev-087.md)。

## 地址

| 服务 | 地址 |
| --- | --- |
| 应用 | http://localhost:3001 |
| PostgreSQL | 127.0.0.1:5432，数据库及用户均为 stock |
| RabbitMQ AMQP | 127.0.0.1:5672 |
| RabbitMQ 管理界面 | http://localhost:15672，用户 stock |
| Redis | 127.0.0.1:6379，仅本机开发访问 |

PostgreSQL 和 RabbitMQ 密码可在本机 `.runtime/credentials.json` 查看。日志在 `.runtime/logs/`；数据库数据、队列数据和 Redis AOF 都位于 `.runtime/`，停止服务不会删除。

## 状态、停止和恢复

```powershell
npm run native:status
npm run native:down
npm run native:up
```

关闭 Worker 的进程会中断执行；任务由租约恢复机制处理，模型调用结果不确定时进入人工检查状态，不应无条件重新提交。正常开发停止前先等待任务结束。

当前应用通过 `.env.native.local` 使用 PostgreSQL。不要用原 `.env` 的 `npm start` 替代 `native:up`，否则可能重新启动 SQLite 模式。修改模型配置后重新运行 `node scripts/native-env.mjs`，再重启原生环境。

## 导入原有账号、规则和记录

先停止旧 SQLite API 写入并备份 `data/`。使用原生环境配置执行：

```powershell
$env:DOTENV_CONFIG_PATH = "$PWD/.env.native.local"
npm run db:import
npm run db:import -- --apply
```

导入规则后由真实 RabbitMQ 和索引 Worker 建立关键词索引。导入不迁移旧 Cookie，需要重新登录。

## 真实联调

```powershell
$env:NATIVE_TEST_URL = 'http://127.0.0.1:3001'
npm run test:native
```

脚本不使用 PGlite、队列或模型替身。它验证 API 保存、PostgreSQL Outbox、RabbitMQ 投递、索引 Worker、关键词检索、Redis Streams、SSE、重复投递、死信，以及 Agent / Python / DeepSeek 与独立回测 Worker。

测试会建立一个“真实联调验证”账号及相关任务，保留日志方便检查，完成后注销测试会话。分析测试会调用已配置的 DeepSeek，可能产生费用。行情使用 AKShare；如已有当天缓存则读取既有行情缓存，不伪造行情。机器可读结果保存在 `.runtime/verification.json`。
