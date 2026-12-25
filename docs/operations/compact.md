# 复盘啦 compact：独立新装

仅用于 896 MiB RAM、有可用 swap 的低并发 Linux 主机。使用 Docker Compose v2，在独立目录放 `compose.compact.yaml`、专用 `.env` 和可写 `./data`（镜像内 node 用户）。不要与旧实例共用目录、卷或项目名，不叠加根 compose。预先在构建机生成并载入 `fupanla:dev076`，必须包含支持 `PG_POOL_MAX` 和 `worker.mjs compact` 的版本；这里不构建、不拉取应用镜像。

## 首次配置

在空目录中执行（已有 `.env` 时不要重建）。两个密码各为独立的 64 位十六进制字符串，直接拼入连接 URL。Compose 拒绝空值，迁移前校验格式；先检查再初始化卷。不要在 shell 导出同名变量覆盖文件，也不要输出完整 `config`。

```sh
umask 077
( set -eC; test ! -e .env; printf 'POSTGRES_PASSWORD=%s\nRABBITMQ_PASSWORD=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env )
docker image inspect fupanla:dev076 --format '{{.Id}}'
mkdir -p data
sudo chown 1000:1000 data  # 先确认镜像 node 的 UID/GID
swapon --show
```

应用共用 `.env`，按需添加模型供应商配置（如 `DEEPSEEK_API_KEY`）。固定生产模式、PostgreSQL、每进程连接池上限 3、关键词重排与 `OTP_MODE=disabled`；不提供模拟验证码。当前短信未配置时不能用验证码登录，不能以就绪检查代替登录验收。Redis 仅限项目私网，无密码，不接入外部网络。

## 启动与验收

```sh
dc() { docker compose -p fupanla-compact -f compose.compact.yaml "$@"; }
dc config -q && dc up -d --wait postgres redis rabbitmq && dc run --rm --no-deps migrate
```

**导入前置条件，不能跳过**：停止旧库写入、备份并核验，另建独立 `./legacy` 可写副本（不能是原目录或链接，确保 SQLite 已 checkpoint，无残留 WAL；镜像 node 用户可读写副本）。首次安装使用空 legacy 目录。首次安装或原先仅验证码登录时，在受信任的服务器 Bash 终端对副本初始化密码；核对手机号，已有密码无需重设。仅首次安装需在副本运行 set-admin；原库角色保持不变。

```bash
read -rp '手机号：' mobile
read -rsp '密码：' pw; echo
printf '%s' "$pw" | dc run --rm -T --no-deps -v "$PWD/legacy:/legacy" -e AGENT_STACK=sqlite -e DATA_DIR=/legacy web node scripts/set-password.mjs "$mobile"
unset pw
# 仅全新建库、明确授权管理员时执行下一行：
# dc run --rm -T --no-deps -v "$PWD/legacy:/legacy" -e AGENT_STACK=sqlite -e DATA_DIR=/legacy web node scripts/set-admin.mjs "$mobile"
```

确保目标是空业务库，不要提前启动 web 或 worker。先预览，核对 users 和 passwordHashes，至少一个可登录的管理员，逐个确认需登录的账号已设置密码；缺失则停止，先修复副本再预览。禁止在运行中的源库执行。仅核对通过才执行 apply。此流程不重置已有 PG 账号。登录会话不迁移。源站重新开放写入后，旧副本不再适合正式切换。

```bash
# 必做：仅对独立副本执行，初始化或重设密码后须重新执行。失败时停止，不删除 WAL。
dc run --rm -T --no-deps -v "$PWD/legacy:/legacy" -e AGENT_STACK=sqlite web node --input-type=module <<'JS'
import {DatabaseSync} from 'node:sqlite';
import {existsSync,lstatSync} from 'node:fs';
for(const file of ['/legacy/auth.sqlite','/legacy/research.sqlite']){
  if(file.endsWith('research.sqlite')&&!existsSync(file))continue;
  if(!lstatSync(file).isFile())throw Error('expected regular file');
  const db=new DatabaseSync(file);
  try {
    if(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy || db.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete' || db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('SQLite copy not ready');
  } finally {db.close()}
}
JS
import_copy() { dc run --rm -T --no-deps -v "$PWD/legacy:/legacy:ro" -e LEGACY_DATA_DIR=/legacy web node scripts/import-compact.mjs "$@"; }
import_copy
```

```bash
import_copy --apply && dc up -d --no-build
dc ps -a
curl -fsS http://127.0.0.1:3101/api/ready
curl -fsS http://127.0.0.1:3101/api/auth/capabilities
dc logs --tail 30 dispatcher worker
docker stats --no-stream
```

等待 migrate 退出 0、三项基础服务和 web healthy，确认 `mockOtp:false`。RabbitMQ 探针只检查 AMQP 监听，另需用已授权账号确认投递、三个队列消费及结果落库。常驻内存上限合计 1120 MiB，并非实际占用；另留系统和旧服务余量，确认 Docker 支持 swap 限制。监控换页、OOM、队列积压和 Redis 写入失败。避免同时回测与采集；仅余量充足时 `dc --profile collector up -d collector`，结束后 `dc --profile collector stop collector`。持续换页或重启时停止负载并扩容。

不部署网关。验收前只用宿主机回环；验收通过并获准后才将 **web 单独** 接入已有 Caddy 网络，配置唯一别名 `fupanla-compact-web`，代理至 `fupanla-compact-web:3001`，保留 Host、启用 HTTPS。重建 web 后需重新接网。回退先恢复原代理，再断开新增网络并执行 `dc --profile collector down`，禁止 `-v`。升级前备份 `.env`、`./data` 和项目三个数据卷（停写后做一致性备份）；已有卷更改 `.env` 不会自动轮换数据库或消息代理密码。
