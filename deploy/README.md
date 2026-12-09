# ynfight 生产部署

FastAPI 对外服务业务 API、对局 SSE 和前端静态文件。内部 Go 网关统一访问模型厂商。

```text
浏览器 → app:8102 → llm-gateway:8110 → 官方模型 API
          ├ app Redis：对局事件与任务
          └ 教程 Redis：临时练习
                    llm-gateway → PostgreSQL 独立 schema + 限流 Redis
```

## 关键约束（改动前先读）

- **SSE 推演流走 Redis 事件总线**（`app/services/scenario/stream.py`）：跨实例投递 + 回放流，**app 可多 worker / 多副本**（都用同一 Redis）。当前默认单进程起步（规模不需要扩），要扩容时给 uvicorn 加 `--workers N` 或加 app 副本，无需改代码。
- **Redis 必须部署**：事件总线、比对缓存、限流计数、登录失败锁定、arq 队列共用它。全部链路可降级（Redis 挂时服务不中断、退化为单进程语义），但没有它功能不完整。
- **生产使用 HTTPS**：在 `8102` 前配置 nginx、Caddy 或云负载均衡，设置 `AUTH_COOKIE_SECURE=true`。通过 `FORWARDED_ALLOW_IPS` 只信任反代来源，并让反代覆盖 `X-Forwarded-Proto`。SSE 路径关闭响应缓冲。Go 网关没有公网端口。
- **单文件镜像**：前端由 `Dockerfile` Stage 1 构建后拷入后端镜像 `static/`，`app/main.py` 挂载 `/assets` + SPA 回退。

## 首次部署

前置：服务器安装 Docker 与 Compose plugin（`docker compose version` 可用），并配置 git 拉取凭据（deploy key / PAT，能让 `git pull` 免交互通过）。

首次运行部署脚本会生成 `deploy/.env.production` 和 `deploy/.env.gateway` 模板。填写配置后再次运行。保护两个文件的权限，备份网关存储密钥。

- `.env.production` 配置 PostgreSQL 口令、`LLM_GATEWAY_TOKEN`（至少 24 个随机字符）和 HTTPS 会话。应用通过 Compose 注入内部网关地址。
- `.env.gateway` 配置独立 PostgreSQL DSN、`LLM_GATEWAY_STORAGE_KEY`、平台厂商 Key、两个 Decisions 模型、分模型费率与三个日预算。模板所示费率以每百万 Token 的整数微元人民币填写。三个日预算为整数微元人民币，零值关闭对应平台调用。已有部署应把厂商 Key 从应用环境迁到此文件。
- 更新网关 `LLM_MODEL` 时同步更新 `.env.production` 中的同名配置。应用用该值区分比对缓存版本。
- 由数据库管理员创建独立登录角色，例如 `llm_gateway`。应用运行 Alembic 迁移后，对该角色授予 `llm_gateway` schema 的使用权。生产网关 DSN 使用这个账号。

```sql
GRANT USAGE ON SCHEMA llm_gateway TO llm_gateway;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA llm_gateway TO llm_gateway;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA llm_gateway TO llm_gateway;
ALTER DEFAULT PRIVILEGES IN SCHEMA llm_gateway
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO llm_gateway;
ALTER DEFAULT PRIVILEGES IN SCHEMA llm_gateway
  GRANT USAGE, SELECT ON SEQUENCES TO llm_gateway;
```

应用入口自动执行 `alembic upgrade head`。在首次授予权限前，应用可以完成迁移与一般浏览，网关健康检查报告存储不可用。完成授权后检查 `/api/ready` 的 `llm_gateway` 和 `decisions` 状态。探针只读取内部就绪状态。

```bash
SERVER=user@server-ip ./deploy/deploy.sh
```

旧模型方案保留名称与模型信息，用户重新录入 Key 后再激活。建议先按厂商账号的实际 RPM 和 TPM 设置限流，再逐步提高平台额度。

## 常用运维

```bash
ssh user@server-ip
cd ~/ynfight
docker compose --env-file deploy/.env.production -f deploy/docker-compose.prod.yml ps    # 状态
docker compose --env-file deploy/.env.production -f deploy/docker-compose.prod.yml logs -f app   # 日志
docker compose --env-file deploy/.env.production -f deploy/docker-compose.prod.yml restart app   # 重启（启动时自动清理僵尸挑战）
```

## 备份 / 迁移

数据库每日自动备份（服务器 cron，7 天滚动）+ 定时拉回本机（`scripts/pull_backup.sh`，异地副本的最简形式，无需对象存储）——脚本、cron 与 Windows 任务计划程序示例见 **[docs/数据库备份与恢复.md](../docs/数据库备份与恢复.md)**。

应用数据卷包含 SECRET_KEY 和日志。迁移服务器时一并保管 `.env.gateway` 的存储密钥，用于解密 PostgreSQL 中的用户凭证。

```bash
docker run --rm -v ynfight_appdata:/appdata -v "$PWD":/backup alpine \
  tar czf /backup/appdata.tar.gz -C /appdata .
```

## 可观测性

Go 网关的内部 `/metrics` 使用服务凭证认证，报告准入拒绝、厂商 429、预留与限流耗时、首个流事件延迟、在途数和估算用量次数。结合 `llm_gateway.budgets` 核对平台日消耗。

- **/metrics**（Prometheus）：HTTP QPS/延迟、`ynfight_llm_calls_total`（LLM 调用成败）、`ynfight_sse_streams_active`（在途推演订阅）。**不要对公网裸奔**——在腾讯云安全组或反代层限制来源 IP。
- **日志**：`LOG_JSON=true` 输出 JSON 行；容器日志 `docker compose logs` 可直接看。腾讯云内推荐两条路：
  1. **CLS 日志服务（推荐，数据不出境、零新增容器）**：CVM 安装日志采集器 → 采集 app 容器 stdout（或 `appdata` 卷内 `data/logs/app-*.log`）→ 建日志主题 → 按 `level=ERROR` 或 5xx 比例配告警策略推到微信/邮件；
  2. **自托管 GlitchTip**（开源、兼容 Sentry 协议、异常聚合最专业）：生产编排里加一个容器，`app` 设 `SENTRY_DSN` 指向它——接入代码尚未加，启用前需先在 `app/main.py` 引入 sentry-sdk（约 5 行）。
  - 未接入前：告警靠 CLS 策略或人工看日志。

## 网关容量验证

假设 1 万日活每天各触发 3 个模型动作，每个动作平均 5 次模型调用，每天约 15 万次调用，全天平均约 1.74 QPS。入口以 50 QPS 为压测目标。单流持续 30 秒时，对应约 1,500 路并发。生产容量还取决于应用和 worker 的连接池、对局 SSE 订阅、供应商限额及节点实际使用量。

先在独立 PostgreSQL 库运行 `alembic upgrade head`，再进入 `gateway/` 用独立 Redis 逻辑库运行下列测试。测试连接两个 Go 网关实例与模拟上游，不调用真实供应商。

```bash
LLM_TEST_DATABASE_URL='postgresql://…/scratch' \
LLM_TEST_REDIS_URL='redis://…/11' LLM_LOAD_DURATION=30m \
  go test -count=1 -timeout 40m -run TestGatewaySustainedStreamingLoad -v ./...
```

## HTTPS / 域名（待办）

拿到域名后：CVM 前叠 nginx（或腾讯云 CLB）+ 证书 → `AUTH_COOKIE_SECURE=true`、`CORS_ORIGINS` 视情况 → 重跑 deploy.sh。nginx 必须 `proxy_buffering off`（SSE）。

## 排障

| 现象 | 排查 |
|---|---|
| 登录后刷新即登出 | `AUTH_COOKIE_SECURE` 与服务器协议不匹配：无 HTTPS 必须 `false` |
| `/api/health` 返回 503 | postgres 未就绪；`docker compose logs postgres` 查看，或检查 `POSTGRES_PASSWORD` 是否已改但 `pgdata` 卷用了旧口令（重建卷：`docker compose down -v`，注意会清数据） |
| health 里 redis=fail | `docker compose logs redis`；Redis 挂不影响主流程（降级），但事件总线退化为单实例语义 |
| 忘记密码 | 联系管理员核验身份，由管理员重置密码 |
| app 启动失败报 SECRET_KEY | 非 DEBUG 下密钥不得为开发默认值；确认 `appdata` 卷可写（entrypoint 会自动生成） |
| 首次构建慢 | 服务器拉取 python/node 基础镜像 + npm ci，属正常；后续 `--build` 走缓存 |
| 前端白屏但 API 正常 | 浏览器强刷缓存；或 `docker compose up -d --build app` 确保 `static/` 为最新构建 |


独立教程使用 Compose 的 `tutorial-redis`，该服务关闭 RDB 和 AOF，教程任务在应用进程运行。首次升级至 `10df8c9932de` 会清理开发版「山道遇匪」及其关联对局和进度，已有用户需重新登录。
