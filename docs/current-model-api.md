# 当前数据模型与接口

> 当前迁移 head 为 `b8d1c0a32641`（基线 `0f2e48a6c1bd`）。平台路由见 `app/api/routes`，AI 路由见 `gateway/public.go`，同源分流见 [执行架构](ai-execution.md)。

## 领域边界

现役玩法是小天下集。用户资产只有自己拥有的奇人和奇术，直接编辑生效，不经过发布、审核或版本控制。小天下集的卷、刻印修订和挑战快照属于玩法内容域，仍保留独立的发布/修订模型。情景在产品语义上统一称为“卷”，只有管理员可以创建和发布卷。

传统对战、loadout、好友、排行榜、通知、提示词调试和试验场域已移除。

## 数据模型

| 表 | 关键字段与关系 |
|---|---|
| `users` | `id`、`username`、`password_hash`、`role`、`deleted_at`、`guide`、`created_at` |
| `abilities` | `id`, `owner_id -> users.id`, `name`, `effect`, `detail`, `understanding`, `created_at`, `updated_at` |
| `characters` | `id`, `owner_id -> users.id`, `name`, `bio`, `created_at`, `updated_at` |
| `character_abilities` | `(character_id, ability_id)` 联合主键，`position` 保证绑定顺序；接口限制最多 4 门 |
| `scenarios` | 小天下集卷本体：`name` 卷名、`subtitle` 副名、`introduction` 介绍、`background` 背景、`rules` 最高优先级规则列表、`victory_condition` 胜利条件、`judgement_rules` 判定规则列表，状态为 `draft/published/deleted` |
| `scenario_rosters` | 卷下的刻印，引用 `character_id`，并保存名称、介绍和奇术快照；不区分官方/玩家 |
| `scenario_roster_revisions` | 刻印修订快照（`revision_number` 唯一递增）；仅属于小天下集内容域 |
| `scenario_roster_abilities` / `scenario_roster_revision_abilities` | 刻印当前/修订的奇术快照，不随用户资产修改而变化 |
| `scenario_challenge_runs` | 卷、刻印和挑战者快照、状态、消息、猜测与派生结果。全局正文存于 `messages[].omniscient`。分支终审 `adjudication_json` 与胜负骨架 `deduction_json` 仅供内部使用 |
| `scenario_roster_progress` | `(roster_id, challenger_id)` 维度的挑战进度和看破卡片 |
| `llm_gateway.profiles` / `wallets` | 官方厂商方案（Key 经版本化 AES-GCM 加密）、当前激活方案（`active_profile` 为空表示平台默认模型）、签到余额 |
| `llm_gateway.actions` / `attempts` / `budgets` | 按业务动作保留用量与结算，按日预留平台成本 |
| `llm_gateway.jobs` | 一条用户命令对应一个持久任务，记录版本、租约、状态和目标。 |
| `llm_gateway.model_minute_limits` | 模型出站的共享分钟计数 |
| `refresh_tokens` | 刷新令牌 sha256 哈希，支持旋转与吊销 |
| `admin_audit_logs` | 管理操作审计（操作者/动作/对象/详情） |
| `llm_traces` / `request_logs` | LLM 与 HTTP 审计记录 |

`Ability.understanding` 是由 Go 按理解版本异步生成的三相因果槽位 JSON；编辑奇术后会重新调度生成。当前仅用于 API 回显（创作者/管理员查看），**未进入**预推演与推演输入；预推演与推演直接读奇术原文（name/effect/detail）。奇人介绍存于 `bio`。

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

登录后可读取已发布的卷、刻印列表及详情。刻印详情根据账号返回作者或挑战者视图，并仅返回该账号有权读取的进度与历史。

用户刻印：`GET/POST /creator/scenarios/{scenario_id}/rosters`、`GET /creator/scenarios/rosters/{roster_id}`、复制和软删除刻印；请求体使用 `character_id`。

管理员卷：`/admin/scenarios/**`，只有管理员可创建、编辑、发布或下线卷；新建默认 `draft`，需 `POST /admin/scenarios/{id}/publish` 才进入公开列表。

`POST /scenario-rosters/{roster_id}/challenges` 接受 `character_id`、`strategy`（可为空串）和 `request_id`（UUID），一次创建并启动推演。同一标识重试返回原对局，提交内容不一致返回 `409`。策略最多 1000 字。

对局的 `guess` 和篇目的 `inquiries`（`kind=guess`）每次最多接收 1000 字，按换行、逗号、分号和顿号拆分后最多 32 条非空猜测。超限返回 `422`，不入队、不扣次数。篇目刷新仍按原文重放已有操作。

`GET /scenario-challenges/{id}` 返回当前观看者可见的回合、`narration_status`、`retryable`、`failed_lanes` 和可选的 `failure_reason`/`failure_stage`。各视角状态为 `ready`、`retrying`（仅手动重试进行中）或 `unavailable`。`failed_lanes` 向挑战者列出失败视角名（含隐藏的 `guardian` 标记，但不含隐藏正文），owner 只看到 `guardian`；`retryable` 仅对挑战者且整局失败或存在 `unavailable` 视角时为 true。`GET /scenario-challenges/{id}/stream` 保留 `deduction_chunk`、`deduction_snapshot`、`narration_chunk`、`narration_snapshot`、`turn`、`done`、`error`。胜负取 `deduction_json.outcome`，`reason` 是从胜负生成的公开文案。`omniscient` 及 `god_unlocked` 继续承载推演正文及解锁状态，`adjudication_json`、`deduction_json` 和转写检查点仅供服务端使用。

`POST /scenario-challenges/{id}/retry` 仅挑战者可调用，owner/其他用户返回 `403`。对局 `failed` 时重试整局（可复用已落库的裁定、骨架和成功阶段结果，不新建对局、不改变已有编号/尝试次数/胜负）；对局 `won`/`lost` 且存在 `unavailable` 视角时重试缺失视角，可传 `{"lanes":["challenger"]}` 只重试指定视角，不传或空对象则重试全部缺失视角。每次重试创建新的 job/action 独立记账；正在进行或无需重试返回 `409`，非法视角返回 `422`。详情和历史的 `my_challenges` 都带 `retryable` 与 `failure_reason`。

中间节点（预推演、裁定链含兜底 LLM 节点、骨架）最终失败或三路正文全部失败时整局 `status="failed"`；至少一路正文成功时整局保持 `won`/`lost`，失败视角只标 `unavailable`，不再自动补写。流式重试由 Bifrost 在真实输出开始前处理，输出开始后的流错误只使该视角失败。

日额度失败的对局详情和 SSE `error` 带有 `status: "failed"` 和 `failure_reason`。已耗尽为 `budget_exhausted`，暂缓期满为 `budget_pending`。同一玩家在同一刻印已有活跃猜测或检定时，新提交返回 `409`。整轮失败的猜测为 `failed` 并退回次数，可带同样的 `failure_reason`。检定的额度失败通过详情中的 `verify_failure_reason` 返回，篇目询问使用 `my_progress.error`。奇术接口提供 `understanding_pending` 与 `understanding_failure_reason`。

可见性口径（Go 对局详情与 Python 个人导出一致）：知识状态 `sees_all(progress, abilities, owner_view)`——刻印作者恒为真，其余人需全破；侧别 `challenger|guardian|both`——`both` 的判据是「挑战者本人就是刻印作者」。二者读时按篇系现算，与 `scenario_challenge_runs.is_trial` 无关，后者仅表示「试炼局，不计入统计」。

## 认证接口

平台的 `/api/health` 与 `/api/ready` 分别报告 `stream_redis` 和 `limiter_redis`。数据库可读时仍返回 HTTP 200，依赖异常通过 `status=degraded` 和分项反映。限流实例不可用时，登录和注册返回 `503 LIMITER_UNAVAILABLE`。

`POST /auth/register` 只接收 `username`、`password`，成功后建立 Cookie 会话，并在同一事务赠送 100 墨迹。`POST /auth/login` 和 `POST /auth/refresh` 同时支持 Cookie 与令牌客户端。刷新在同一事务中旋转令牌。退出撤销当前会话，改密和注销撤销账号所有会话。

个人接口为 `GET /auth/me`、`PUT /auth/me/password`（原密码和新密码）、`DELETE /auth/me`（密码确认）、`GET /auth/me/export`（对局内容沿用本人可见范围）。忘记密码联系管理员，经核验后通过管理端重置。

## 管理与模型方案

管理员保留 `/admin/stats`、`/admin/users`、`/admin/abilities`（含 `backfill`）、`/admin/audit-logs`、`/admin/traffic` 和 `/admin/llm-traces`。

用户通过 `GET /llm/providers` 取得官方厂商与模型目录。方案使用 `GET/POST /llm-profiles`、`PUT/DELETE /llm-profiles/{id}`，以及 `POST /llm-profiles/{id}/activate` 或 `test`。写入选择厂商和模型，地址由网关决定，不允许自定义 URL；新建方案不会自动激活。`GET /llm-profiles` 的 `is_active` 表示当前激活方案，无激活方案时为平台默认模型。`PUT /llm/selection` 接收 `{"profile_id": number|null}`：数字选择归属于当前用户的个人方案，`null` 选择平台默认模型；非法/他人方案分别返回 `422`/`404`。全部 9 个聊天节点（预推演、兜底裁定、骨架、三路正文、奇术理解、猜词、检定）按当前选择路由，选择个人方案时不扣平台墨迹，失败不回落平台；Jev/Liquid 始终使用平台配置。删除当前激活方案会回到平台默认。

模型执行中，9 个聊天节点经 Bifrost Core 出站（上游网络/5xx/429 同 Key 最多重试 2 次，无模型/凭证 fallback 链），返回内容 JSON/结构/业务校验失败由业务层默认再尝试一次（2 次总尝试，逐节点可覆盖）；Jev/Liquid 直连 Decisions API，未决题按 `Jev → Jev 重试 → Liquid → 兜底 LLM 节点` 逐级升级，兜底节点按未决题并发调用。失败尝试不扣用户墨迹；Bifrost 内部隐藏重试的消耗由平台吸收并记录重试次数，日额度只按最终成功响应记账。

`GET /llm/credits` 返回墨迹余额和今日签到状态。`points` 和 `available` 均为当前余额，可以为负数。`POST /llm/credits/check-in` 按上海日历日发放 30 墨迹，先抵扣欠额，签到余额上限为 300，超过上限的存量余额仍可使用。新动作首次使用正倍率平台模型时要求余额为正，同一账号的扣墨动作依次准入。动作完成后按正式交付采纳的 Token 乘以模型倍率汇总，每 1,000 个折算 Token 扣 1 墨迹，汇总后向上取整。余额允许扣至负数，余额为零或负数时新动作返回 `insufficient_points`，恢复为正后即可继续。对局须交付至少一份挑战者可见的正文。零倍率平台模型单独记量，免项目墨迹及共享日额度，终审默认倍率为 0。`GET /llm/usage` 返回最近结算的业务动作、墨迹以及各节点用量来源，缺失用量的估算值单独标记。

所有非公开接口需要登录；`/admin/**` 需要管理员权限。

## 迁移

迁移 `0f2e48a6c1bd` 初始化 Python 平台与 Go 网关的现役结构。`9f1c2d3e4a5b` 删除双凭证优先级字段 `wallets.preference`。`b8d1c0a32641` 增加引导进度、卷解锁判定，并在没有卷和篇目时写入初始内容。

## 入世集篇目

| 方法及路径 | 契约 |
|---|---|
| `GET /api/levels` | 登录后返回已发布篇目、编号、解锁状态及两项独立成就 `passed`（挑战成功）和 `all_cracked`（看破当前篇目的全部奇术） |
| `GET /api/levels/{id}` | 返回背景、公开对手、当前奇术门数、个人询问进度和对局摘要。未解锁返回 403，草稿返回 404 |
| `POST /api/levels/{id}/challenges` | 提交 `character_id`、可为空字符串的 `strategy` 和幂等 `request_id`。对局详情和实时流复用 `/api/scenario-challenges/{id}` |
| `POST /api/levels/{id}/inquiries` | 提交 `kind` 为 `guess`、`verify` 或 `refresh`。猜测额外提交 `text`。成功受理返回 202，轮询篇目详情读取 `my_progress.job`、结果和错误 |
| `GET/POST /api/admin/levels` | 管理员读取列表或创建草稿 |
| `GET/PUT /api/admin/levels/{id}` | 管理员读取或保存完整配置。保存已发布篇目即时生效 |
| `POST /api/admin/levels/{id}/publish` | 按发布顺序排号，尚无已发布篇目时从 1 开始 |

篇目复用卷和对局的存储结构。非空 `level_number` 区分篇目，0 表示尚未排序的草稿。官方对手与篇目共用 UUID，所有者为空。奇术修订号只在配置生效且奇术清单变化时递增。通过使用首次胜利记录，篇目结算和猜测并发时按同一顺序锁定进度与对局。猜测刷新保留操作日志，成功后覆盖结果，不改余额。历史对局以快照与各局的全文解锁标记为准。


## 新手引导与小天下集

`GET /api/auth/me` 和注册响应提供 `guide`（`step`、`path`、`pair`）与 `volumes_unlocked`。新注册账号从 `sail` 开始，已有账号默认 `done`。`PUT /api/auth/me/guide` 保存当前账号的步骤、页面路径和预设下标。路径只允许首页、异闻录、入世集和小天下集。服务端不保存未提交的文本，本机按账号暂存草稿。主动退出与跳过都会结束本段。首段结束后为 `waiting`，解锁后首次从首页进入小天下集时询问第二段，结束后为 `done`。设置重温使用内存示例，不更新正式进度。

注册事务仅发放一次 100 墨迹。首次收录、推演与猜测使用正式业务接口，沿用平台模型的计费、失败和同局重试规则。第一篇结算后得到三次猜测机会，收到一次点评即可完成教学，不要求获胜或看破。

`volumes_unlocked(player)` 仅检查入世集前三篇的实际首胜记录。公开卷、刻印、挑战、重试和猜测共用该限制，未达条件返回 403。`GET /api/auth/me/records` 独立列出本人小天下集对局，正文沿用单局权限。历史浏览不授予挑战权限。管理员的后台立卷操作独立鉴权。

新库迁移读取 `migrations/versions/opening.json` 中的三篇、封喉卷和刻印快照。系统作者不可登录，不列入玩家管理。已有内容的库跳过初始数据写入。
