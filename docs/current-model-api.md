# 当前数据模型与接口

> 状态：2026-11-19 复核，与迁移 head `a7b8c9d0e1f2` 对齐（本轮：预推演分支终审 + 结构化推演骨架 + 三段隔离转写）。

本文以 `app/models`、`app/schemas` 和 `app/api/routes` 的当前实现为准。

## 领域边界

现役玩法是小天下集。用户资产只有自己拥有的奇人和奇术，直接编辑生效，不经过发布、审核或版本控制。小天下集的卷、刻印修订和挑战快照属于玩法内容域，仍保留独立的发布/修订模型。情景在产品语义上统一称为“卷”，只有管理员可以创建和发布卷。

传统对战、loadout、好友、排行榜、通知、提示词调试和试验场域已移除。

## 数据模型

| 表 | 关键字段与关系 |
|---|---|
| `users` | `id`, `username`, `password_hash`, `email`（存量字段）, `role`（`user`/`admin`）, `deleted_at`（注销软删）, `active_profile_id -> llm_profiles.id`, `created_at` |
| `abilities` | `id`, `owner_id -> users.id`, `name`, `effect`, `detail`, `understanding`, `created_at`, `updated_at` |
| `characters` | `id`, `owner_id -> users.id`, `name`, `bio`, `created_at`, `updated_at` |
| `character_abilities` | `(character_id, ability_id)` 联合主键，`position` 保证绑定顺序；接口限制最多 4 门 |
| `scenarios` | 小天下集卷本体：`name` 卷名、`subtitle` 副名、`introduction` 介绍、`background` 背景、`rules` 最高优先级规则列表、`victory_condition` 胜利条件、`judgement_rules` 判定规则列表，状态为 `draft/published/deleted` |
| `scenario_rosters` | 卷下的刻印，引用 `character_id`，并保存名称、介绍和奇术快照；不区分官方/玩家 |
| `scenario_roster_revisions` | 刻印修订快照（`revision_number` 唯一递增）；仅属于小天下集内容域 |
| `scenario_roster_abilities` / `scenario_roster_revision_abilities` | 刻印当前/修订的奇术快照，不随用户资产修改而变化 |
| `scenario_challenge_runs` | 单次挑战的卷、刻印、挑战者快照，以及消息、猜词、派生结果 JSON、`deduction_text`（全局推演正文，终局保留审计）、`adjudication_json`（预推演分支问题/Jev-Liquid 答案/终审文本）和 `deduction_json`（`outcome` achieved/failed、`reason`、主大纲 `outline`、`challenger_outline`、`guardian_outline`）。后两列为内部列，不进入 API 响应 |
| `scenario_roster_progress` | `(roster_id, challenger_id)` 维度的挑战进度和看破卡片 |
| `llm_gateway.profiles` / `wallets` | 官方厂商方案（Key 经版本化 AES-GCM 加密）、激活方案、签到余额和路由偏好 |
| `llm_gateway.actions` / `attempts` / `budgets` | 按业务动作保留用量与结算，按日预留平台成本 |
| `llm_settlements` | 业务事务里的待确认结果，网关幂等接收 |
| `refresh_tokens` | 刷新令牌 sha256 哈希，支持旋转与吊销 |
| `admin_audit_logs` | 管理操作审计（操作者/动作/对象/详情） |
| `llm_traces` / `request_logs` | LLM 与 HTTP 审计记录 |

`Ability.understanding` 是由可靠性层异步生成的三相因果槽位 JSON；编辑奇术后会重新调度生成。当前仅用于 API 回显（创作者/管理员查看），**未进入**预推演与推演输入；预推演与推演直接读奇术原文（name/effect/detail）。奇人介绍 `bio` 沿用旧版奇人风格字段的语义；`style`/`tactic` 已从当前模型删除。

删除奇术会先解除所有奇人绑定；删除奇人会使已发布刻印的 `character_id` 置空，但刻印和挑战快照继续保留。

## 用户接口（`/api/creator`）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/creator/abilities` | 当前用户的奇术 |
| `POST` | `/creator/abilities` | 创建奇术 |
| `GET` | `/creator/abilities/{id}` | 查看自己的奇术 |
| `PUT` | `/creator/abilities/{id}` | 直接修改名称、效果、详述 |
| `DELETE` | `/creator/abilities/{id}` | 删除奇术并解除绑定 |
| `GET` | `/creator/characters` | 当前用户的奇人 |
| `POST` | `/creator/characters` | 创建奇人并绑定 `ability_ids` |
| `GET` | `/creator/characters/{id}` | 查看奇人与完整奇术 |
| `PUT` | `/creator/characters/{id}` | 修改字段并以 `ability_ids` 原子替换绑定顺序 |
| `DELETE` | `/creator/characters/{id}` | 删除自己的奇人 |

创建/更新奇人时，所有 `ability_ids` 必须属于当前用户，重复 ID 会去重，最多 4 门。其他用户的资产统一返回 404。

## 小天下集接口

公开读取：`GET /scenarios`、`GET /scenarios/{id}`、`GET /scenarios/{id}/rosters`、`GET /scenarios/{id}/rosters/{roster_id}`。匿名刻印详情为 `viewer_role=guest`，只含已发布卷与刻印公开简介和统计。正式账号可读取自己的私人进度与历史，要求正式视图时使用 `?member_view=true`。

用户刻印：`GET/POST /creator/scenarios/{scenario_id}/rosters`、`GET /creator/scenarios/rosters/{roster_id}`、复制和软删除刻印；请求体使用 `character_id`。

管理员卷：`/admin/scenarios/**`，只有管理员可创建、编辑、发布或下线卷；新建默认 `draft`，需 `POST /admin/scenarios/{id}/publish` 才进入公开列表。

`POST /scenario-rosters/{roster_id}/challenges` 接受 `character_id`、`strategy`（可为空串）和 `request_id`（UUID），一次创建并启动推演。同一标识重试返回原对局，提交内容不一致返回 `409`。仅提交 `character_id` 的旧客户端仍可通过 `actions` 或 `derive` 补交策略。

`GET /scenario-challenges/{id}` 返回当前观看者可见的回合和 `narration_status`，各视角状态为 `ready`、`retrying` 或 `unavailable`。`GET /scenario-challenges/{id}/stream` 保留 `deduction_chunk`、`deduction_snapshot`、`narration_chunk`、`narration_snapshot`、`turn`、`done`、`error`。胜负取 `deduction_json.outcome`，`reason` 是从胜负生成的公开文案。`omniscient` 及 `god_unlocked` 继续承载推演正文及解锁状态，`adjudication_json`、`deduction_json` 和转写检查点仅供服务端使用。

可见性口径（`services/scenario/views.py`）：知识状态 `sees_all(progress, abilities, owner_view)`——刻印作者恒为真，其余人需全破；侧别 `challenger|guardian|both`——`both` 的判据是「挑战者本人就是刻印作者」。二者读时按关系现算，与 `scenario_challenge_runs.is_trial` 无关，后者仅表示「试炼局，不计入统计」。

## 认证接口

`POST /auth/register` 只接收 `username`、`password`，成功后建立 Cookie 会话。`POST /auth/login` 和 `POST /auth/refresh` 同时支持 Cookie 与令牌客户端。刷新在同一事务中旋转令牌。旧版无会话标识的凭证需要重新登录。退出撤销当前会话，改密和注销撤销账号所有会话。

个人接口为 `GET /auth/me`、`PUT /auth/me/password`（原密码和新密码）、`DELETE /auth/me`（密码确认）、`GET /auth/me/export`（对局内容沿用本人可见范围）。忘记密码联系管理员，经核验后通过管理端重置。

## 管理与模型方案

管理员保留 `/admin/stats`、`/admin/users`、`/admin/abilities`（含 `backfill`）、`/admin/audit-logs`、`/admin/traffic` 和 `/admin/llm-traces`。

用户通过 `GET /llm/providers` 取得官方厂商与模型目录。方案使用 `GET/POST /llm-profiles`、`PUT/DELETE /llm-profiles/{id}`，以及 `POST /llm-profiles/{id}/activate` 或 `test`。写入选择厂商和模型，地址由网关决定。旧方案重新录入 Key 后可激活。

`GET /llm/credits` 返回余额、可用点数和今日签到状态。`POST /llm/credits/check-in` 按上海日历日发放 100 点，余额上限 1,000 点。`PUT /llm/preference` 接受 `personal` 或 `platform`。`GET /llm/usage` 返回最近结算的业务动作、点数以及各节点用量来源，缺失尾包的估算值单独标记。

所有非公开接口需要登录；`/admin/**` 需要管理员权限。

## 迁移

当前 Alembic head 为 `43b17a6f82de`。该迁移新增网关 schema 与结算确认表，旧模型方案仅复制非密钥字段。历史迁移见 [清理记录-02-migrations.md](清理记录-02-migrations.md)。

## 正式关卡

| 方法及路径 | 契约 |
|---|---|
| `GET /api/levels` | 登录后返回已发布关卡及编号、通关和解锁状态 |
| `GET /api/levels/{id}` | 返回背景、公开对手、当前奇术门数、个人询问进度和对局摘要。未解锁返回 403，草稿返回 404 |
| `POST /api/levels/{id}/challenges` | 提交 `character_id`、可为空字符串的 `strategy` 和幂等 `request_id`。对局详情和实时流复用 `/api/scenario-challenges/{id}` |
| `POST /api/levels/{id}/inquiries` | 提交 `kind` 为 `guess`、`verify` 或 `refresh`。猜测额外提交 `text`。成功受理返回 202，轮询关卡详情读取 `my_progress.job`、结果和错误 |
| `GET/POST /api/admin/levels` | 管理员读取列表或创建草稿 |
| `GET/PUT /api/admin/levels/{id}` | 管理员读取或保存完整配置。保存已发布关卡即时生效 |
| `POST /api/admin/levels/{id}/publish` | 按发布顺序排号，尚无已发布关卡时从 1 开始 |

关卡复用卷和对局的存储结构。非空 `level_number` 区分关卡，0 表示尚未排序的草稿。官方对手与关卡共用 UUID，所有者为空。奇术修订号只在配置生效且奇术清单变化时递增。通关使用首次胜利记录，关卡结算和猜测并发时按同一顺序锁定进度与对局。猜测刷新保留操作日志，成功后覆盖结果，不改余额。历史对局以快照与各局的全文解锁标记为准。


## 独立教程

教程入口为 `GET /api/tutorial`，同时为访客建立独立练习 Cookie。练习请求发送标签页标识 `X-Tutorial-Tab`。已登录浏览器发送 `X-Tutorial-Member: true`，会话过期时得到 401，可续签后重试。

| 方法及路径 | 契约 |
|---|---|
| `POST /api/tutorial/runs` | 传 `request_id` 开启独立练习。重复标识幂等，访客浏览器每天最多 3 次，按北京时间计算 |
| `GET /api/tutorial/runs/{id}` | 读取当前练习。状态为 `draft`、`running`、`failed`、`inquiry` 或 `complete` |
| `PUT /api/tutorial/runs/{id}/practice` | 保存一位练习奇人、一门练习奇术、装配状态及策略 |
| `POST /api/tutorial/runs/{id}/deduction` | 传 `request_id` 发起推演。完成一次胜负结算后进入询问，技术失败最多重试一次 |
| `POST /api/tutorial/runs/{id}/inquiry` | 传 `text`，提交蓑翁指定的原句后解锁全文并完成练习 |

练习正文与草稿最多保留两小时，存放在关闭 RDB 和 AOF 的专用 Redis。普通流量表、模型追踪表、账号资产及正式对局均不收录练习。共享限流默认每来源每天 30 次、全站每天 300 次。
