# Python 平台与 Go AI 执行服务

## 一个对局如何完成

```mermaid
flowchart LR
    UI[浏览器] --> Edge[Vite 或 Nginx]
    Edge -->|登录、资产、卷与刻印| P[FastAPI 8102]
    Edge -->|对局、SSE、猜词、篇目、模型方案| A[Go 8111]
    P -->|鉴权与业务写入| DB[(PostgreSQL)]
    P -->|奇术理解与注销清理| DB
    A -->|会话校验、任务、结果、账务| DB
    A -->|进程内调用| Q[按用户轮转]
    Q -->|跨副本准入与发送授权| DB
    P -->|登录与注册限流| L[(限流 Redis)]
    Q --> B[Bifrost Core（聊天节点）]
    Q --> D[直连 Decisions API（Jev/Liquid）]
    B --> M[模型厂商]
    D --> M
    A --> R[(SSE 快照与事件 Redis)]
    P -.只探活.-> H[Go 8110]
```

1. FastAPI 登录后签发会话。Go 使用同一 `JWT_ALGORITHM` 校验签名（默认 HS256），并核对过期时间、用户和会话。管理员权限从数据库读取。浏览器提供的 `X-LLM-User` 无效。只有配置在受信来源内的上层代理能声明 HTTPS。
2. 提交策略时，Go 同事务保存对局快照、请求标识和一条 `battle` 任务。相同请求返回原对局，冲突内容返回 409。Python 不为对局保持等待模型的协程，也不转发 SSE。
3. Go 用 `FOR UPDATE SKIP LOCKED` 领取任务。租约 90 秒，每 25 秒续期。模型调用预留与业务提交都检查租约版本，旧执行者不能在被接管后重新预留或覆盖结果。调用厂商期间不占用数据库事务。
4. 预推演生成问题后，未决题按 `Jev → Jev 重试 → Liquid → 兜底 LLM 节点（按题并发）` 逐级处理；裁定、骨架分别落库。三种视角并行转写，胜负取骨架的 `outcome`。任一中间节点最终失败或三路正文全败时整局 failed；部分视角失败只标该视角 `unavailable`，不再自动补写，挑战者可在同局重试并复用已落库的裁定、骨架和成功视角。猜词按原子和奇术并发配对，逐项提交。篇目刷新按操作历史重放，在版本未变时一次替换结果。
5. 浏览器直接订阅 Go。每个订阅最多缓冲 128 个事件，慢读者断开后可重新订阅。Redis 按对局、视角、生成批次和序号保存快照。缺段时以完整快照替换。终局从数据库重新读取，服务端每 15 秒检查结束状态并发送心跳，浏览器 45 秒未收到数据后重连。只有已解锁的挑战者或自家试炼可以接收全文。
6. 其他入口复用同一模型执行逻辑。平台创建或修改奇术时，同事务提交带版本的理解任务。旧版本不能覆盖新内容。注销时撤销会话并提交模型方案清理。新手引导使用正式篇目与对局。

## 限流、费用与恢复

- `gateway/internal/scheduler` 负责实例内用户轮转。PostgreSQL 在同一短事务内校验墨迹余额、登记发送授权、全局和单用户并发、全局与用户 RPM、供应商账号 RPM 与 TPM，并预留平台日额度。任一拒绝回滚整个准入事务。各副本独立排队，共享限额。正常等待上限为 15 秒。限流 Redis 用于登录、注册和挑战入口。
- 官方端点和模型由服务端目录控制，`LLM_BASE_URL` 由部署方设置。9 个聊天节点（预推演、兜底裁定、骨架、三路转写、奇术理解、猜词、检定）通过 Bifrost Core 出站：上游网络/5xx/429 由 Bifrost 同 Key 重试（`max_retries=2`），不做模型或凭证 fallback 链；业务层只对 JSON、结构或业务校验不合格的返回内容重新生成（默认 2 次总尝试，可按节点覆盖）。Jev/Liquid 走 Decisions API 直连，不进入 Bifrost。用户在设置中全局选择平台默认模型（消耗墨迹）或某个个人方案（自己的 Key、不消耗墨迹）；全部聊天节点按当前选择解析路由，个人方案失败不回落平台，Jev/Liquid 始终使用平台。个人方案仅限目录内官方厂商与模型，不允许自定义 URL，密钥加密存储。
- 每次调用用动作、节点、步骤和尝试号标识；业务重试使用新的尝试号，Bifrost 内部重试不新增账本行。模型返回后加密落库。接管者等候原授权在有效期内的结果，然后从已持久化的响应继续。确定未出站可释放原分钟额度和重领授权。到期仍无法确认的调用按保守用量回收，不能自动重发或换源。HTTP 请求与本地事务之间存在厂商可能已经计量、本站拿不到结果的窗口。完成动作的回放密文保留约 24 小时。失败或内容不合格的尝试不扣用户墨迹；Bifrost 内部隐藏重试的消耗由平台吸收，仅记录重试次数日志/指标，日额度只按最终成功响应记账。
- 正倍率的平台调用在首次出站前取得动作级日额度许可。按上海日历日核销调用的实际 Token，缺失时采用预留估算。核销按动作分散写入日账分片，首次授权汇总全部分片。剩余预估占满额度时短暂等待，核销达到上限后，新的正倍率调用返回 `budget_exhausted`。已有许可的动作继续，允许尾部超额。零倍率平台模型单独记量，继续受 RPM、TPM 和并发限制。终审默认倍率为 0，可由部署者调高。
- 正倍率平台动作首次出站时检查墨迹余额。同一账号的新扣墨动作等待上一笔结算，余额为正即可开始，随后按完整动作结算。玩家只为交付所采纳的用量消耗墨迹，按动作汇总计费 Token × 模型倍率，每 1,000 个折算 Token 扣 1 墨迹，向上取整。余额可扣为负数，恢复为正后可开启新的扣墨动作。对局保留已确定胜负，至少一份正文对挑战者可见才结算墨迹。普通刻印的猜测和检定按玩家及刻印串行。整轮失败的猜测保留失败记录并退还一次次数。
- `8110/metrics` 需要服务令牌。工作流恢复时，读取已保存的模型结果计入 `ynfight_gateway_replays_total`，不计入新请求或拒绝次数。重点观察 `ynfight_ai_workflows_active`、`ynfight_gateway_in_flight`、`ynfight_sse_streams_active`、`ynfight_sse_slow_disconnects_total` 和 `ynfight_gateway_bifrost_retries_total`。`/api/ready` 单独报告平台模型和裁定可用性。预算耗尽时仍可浏览平台。

## 开发启动和验证

本地开发使用 `ynfight_dev`。根目录 `dev.bat` 创建该库并运行 `alembic upgrade head`，随后启动 AI 网关、平台和前端。新库预置入世集前三篇及其对手，也预置小天下集的封喉卷和官方刻印。需要开发管理员时，先正常注册，再运行 `uv run python -m scripts.make_admin <用户名>`。旧测试数据归档见 [数据库备份与恢复](数据库备份与恢复.md)。

`uv run --no-sync python -m scripts.dual_instance_check` 在隔离库运行两个 Go 进程，验证接管、SSE、共享日额度拒绝和墨迹结算。追加 `--kill-during-provider` 验证原执行进程中途退出。`uv run --no-sync python -m scripts.benchmark_ai` 在隔离库测量现役执行链路。此前的数据和对照方法见 [历史压测](benchmarks/2026-12-11-ai-execution-baseline.md)。

### 2026-12-13 开发库切换验收

| 命令 | 范围 |
| --- | --- |
| `uv run --no-sync alembic upgrade head`、`uv run --no-sync alembic heads`、`uv run --no-sync alembic check` | 空 PostgreSQL 库应用全部迁移，确认 ORM 无结构漂移 |
| `go test -count=1 ./...`、`go test -race -count=1 ./...`、`go vet ./...` | 网关全量，含独立 PostgreSQL 和 Redis 上的租约、准入、结算与实时事件 |
| `uv run --no-sync pytest tests/ -q` | 75 项通过。设 `YNFIGHT_TEST_PORT=62108` 和 `YNFIGHT_TEST_AI_ROLE=llm_gateway`。测试库从空库建立，Go 按 `tests/ai-grants.sql` 取得权限。覆盖注册登录、引导、奇术理解、刻印、对局、猜测、检定和正文可见性 |
| `.venv/Scripts/python.exe -m scripts.make_admin <用户名>` | 隔离库先注册普通账号，提权前后台接口返回 403，提权后返回 200 |
| `uv run --no-sync python -m scripts.dual_instance_check --pg-port 62108` | 模拟上游下，两实例接管后只结算 1 墨迹。日额度耗尽后经两个入口提交均失败，余额与上游调用数保持原值 |
| `uv run --no-sync python -m scripts.dual_instance_check --pg-port 62108 --kill-during-provider` | 原实例调用中退出，接管者完成对局与结算。结果未知的请求只出现一次 |
| `npm run build`、`npm run nav:check` | TypeScript、前端构建与静态路由 |
| `uv run --no-sync ruff check app gateway migrations scripts tests` | Python 静态检查 |
