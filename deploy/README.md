# ynfight 生产部署

> 历史部署草稿。以下内容对应归档时的部署方案，服务器发布需按现役数据库基线重新准备。

生产由 Nginx 在 8102 提供同源入口。平台路由和静态文件转给 FastAPI，AI 路由直接转给 Go 8111。仅内部开放 8110。SSE 关闭缓冲，读超时 180 秒。多副本共享 PostgreSQL 和两个 Redis 实例。`redis` 保存 SSE 临时快照并转发事件。`llm-limit-redis` 保存登录、注册和创建挑战的入口限流计数，使用 `noeviction`。PostgreSQL 保存模型出站准入、用量和结算。

接入 HTTPS 时，外层代理必须覆盖 `X-Real-IP` 与 `X-Forwarded-Proto`，并关闭 SSE 缓冲。`TRUSTED_EDGE_CIDR` 只填该代理的来源网段，设置 `AUTH_COOKIE_SECURE=true`。禁止将受信来源设为全网。公网明文连接无法提交模型密钥。

## 首次部署

前置：服务器安装 Docker 与 Compose plugin（`docker compose version` 可用），并配置 git 拉取凭据（deploy key / PAT，能让 `git pull` 免交互通过）。

首次运行部署脚本会生成缺少的 `deploy/.env.production` 和 `deploy/.env.gateway` 模板。填写配置并创建下述数据库角色后再次运行。脚本会等待平台完成迁移，执行授权脚本，再启动 AI 服务和入口并等待就绪。授权失败时部署会停止。保护两个文件的权限，备份网关存储密钥。

- `.env.production` 配置随机的 `SECRET_KEY`（两个服务共用，已有部署可从原应用数据卷沿用）、PostgreSQL 口令、`LLM_GATEWAY_TOKEN`（至少 24 个随机字符）和 HTTPS 会话。应用通过 Compose 注入内部网关地址。
- `.env.gateway` 配置独立 PostgreSQL DSN、`LLM_GATEWAY_STORAGE_KEY`、平台厂商 Key、两个 Decisions 模型、模型点数倍率（LLM_MODEL_MULTIPLIERS）和共享 Token 日预算（LLM_DAILY_TOKEN_BUDGET）。日额度按上海日历日统计正倍率平台模型。额度配置为 0 时，新动作仍可用显式 0 倍率模型或合规的自带 Key。已有部署应把厂商 Key 从应用环境迁到此文件。平台与 Go 从同一 Compose 配置读取 `JWT_ALGORITHM`，支持 HS256、HS384 和 HS512。
- 数据库管理员创建专用登录角色 `llm_gateway`，将其连接串配置到 `.env.gateway`。账号只能读取鉴权所需列，另有对局、关卡、模型账务和追踪所需的读写权限。手动部署时每次迁移后由库所有者执行 [ai-grants.sql](ai-grants.sql)。

```bash
cd deploy
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build --wait app
docker compose --env-file .env.production -f docker-compose.prod.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U ynfight -d ynfight < ai-grants.sql
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build --wait
```

切换旧版前先停新请求，保留历史执行进程直到排空，按 [切换检查](../docs/ai-execution.md) 核对。首次部署可跳过排空。

应用入口自动执行 `alembic upgrade head`。在首次授予权限前，应用可以完成迁移与一般浏览，网关健康检查报告存储不可用。启用平台 AI 的环境在完成授权后检查 `/api/ready` 的 `llm_gateway`、`platform_configured`、`platform` 和 `decisions`，再实际发起一次试炼并核对正文及点数。进程健康检查允许额度耗尽后的浏览，不能替代业务验收。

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
docker compose --env-file deploy/.env.production -f deploy/docker-compose.prod.yml restart app   # 重启
```

## 备份 / 迁移

数据库每日自动备份（服务器 cron，7 天滚动）+ 定时拉回本机（`scripts/pull_backup.sh`，异地副本的最简形式，无需对象存储）——脚本、cron 与 Windows 任务计划程序示例见 **[docs/数据库备份与恢复.md](../docs/数据库备份与恢复.md)**。

升级到 `b42f8c1e603d` 前先备份数据库并暂停入口，等待旧执行器及独立练习结束。迁移会删除旧引导字段并发布第一关，需要 1 号关卡尚未被占用。新版健康后，可删除同一 Compose 项目内标记为 `tutorial-redis` 的旧容器。

应用数据卷保存日志，JWT 密钥由 .env.production 提供。迁移服务器时一并保管 `.env.gateway` 的存储密钥，用于解密 PostgreSQL 中的用户凭证。

```bash
docker run --rm -v ynfight_appdata:/appdata -v "$PWD":/backup alpine \
  tar czf /backup/appdata.tar.gz -C /appdata .
```

## 可观测性

Go 网关的内部 `/metrics` 使用服务凭证认证，报告准入拒绝、厂商 429、预留与限流耗时、首个流事件延迟、在途数和估算用量次数。结合 `llm_gateway.budgets` 核对平台日消耗。

- **/metrics**（Prometheus）：HTTP QPS/延迟、Go 内部指标包含 `ynfight_sse_streams_active` 和 `ynfight_ai_workflows_active`。**不要对公网裸奔**——在腾讯云安全组或反代层限制来源 IP。
- **日志**：`LOG_JSON=true` 输出 JSON 行；容器日志 `docker compose logs` 可直接看。腾讯云内推荐两条路：
  1. **CLS 日志服务（推荐，数据不出境、零新增容器）**：CVM 安装日志采集器 → 采集 app 容器 stdout（或 `appdata` 卷内 `data/logs/app-*.log`）→ 建日志主题 → 按 `level=ERROR` 或 5xx 比例配告警策略推到微信/邮件；
  2. **自托管 GlitchTip**（开源、兼容 Sentry 协议、异常聚合最专业）：生产编排里加一个容器，`app` 设 `SENTRY_DSN` 指向它——接入代码尚未加，启用前需先在 `app/main.py` 引入 sentry-sdk（约 5 行）。
  - 未接入前：告警靠 CLS 策略或人工看日志。

## 网关容量验证

假设 1 万日活每天各触发 3 个模型动作，每个动作平均 5 次模型调用，每天约 15 万次调用，全天平均约 1.74 QPS。入口以 50 QPS 为压测目标。单流持续 30 秒时，对应约 1,500 路并发。生产容量还取决于 Go 与平台的连接池、对局 SSE 订阅、供应商限额及节点实际使用量。

先在独立 PostgreSQL 库运行 `alembic upgrade head`，再进入 `gateway/` 运行下列测试。测试连接两个 Go 网关实例与模拟上游。

```bash
LLM_TEST_DATABASE_URL='postgresql://…/scratch' \
LLM_LOAD_DURATION=30m \
  go test -count=1 -timeout 40m -run TestGatewaySustainedStreamingLoad -v ./...
```

## HTTPS / 域名（待办）

拿到域名后：CVM 前叠 nginx（或腾讯云 CLB）+ 证书 → `AUTH_COOKIE_SECURE=true`、`CORS_ORIGINS` 视情况 → 重跑 deploy.sh。nginx 必须 `proxy_buffering off`（SSE）。

## 排障

| 现象 | 排查 |
|---|---|
| 登录后刷新即登出 | `AUTH_COOKIE_SECURE` 与服务器协议不匹配：无 HTTPS 必须 `false` |
| `/api/health` 返回 503 | postgres 未就绪；`docker compose logs postgres` 查看，或检查 `POSTGRES_PASSWORD` 是否已改但 `pgdata` 卷用了旧口令（重建卷：`docker compose down -v`，注意会清数据） |
| `stream_redis` 不可用 | 检查 `redis` 容器。实时流和续传可能受影响，已完成的对局结果仍可从 PostgreSQL 读取 |
| `limiter_redis` 不可用 | 检查 `llm-limit-redis` 容器。登录、注册和创建挑战会拒绝，请同时查看 Redis 写入拒绝、内存和延迟 |
| 忘记密码 | 联系管理员核验身份，由管理员重置密码 |
| app 启动失败报 SECRET_KEY | 非 DEBUG 下密钥不得为开发默认值；确认 `appdata` 卷可写（entrypoint 会自动生成） |
| 首次构建慢 | 服务器拉取 python/node 基础镜像 + npm ci，属正常；后续 `--build` 走缓存 |
| 前端白屏但 API 正常 | 浏览器强刷缓存；或 `docker compose up -d --build app` 确保 `static/` 为最新构建 |
