# AGENTS.md
Behavioral guidelines to reduce common LLM coding mistakes. Merge with project-specific instructions as needed.

Tradeoff: These guidelines bias toward caution over speed. For trivial tasks, use judgment.

Think Before Coding
Don't assume. Don't hide confusion. Surface tradeoffs.
Before implementing:

•State your assumptions explicitly. If uncertain, ask.
•If multiple interpretations exist, present them - don't pick silently.
•If a simpler approach exists, say so. Push back when warranted.
•If something is unclear, stop. Name what's confusing. Ask.

Simplicity First
Minimum code that solves the problem. Nothing speculative.
•No features beyond what was asked.
•No abstractions for single-use code.
•No "flexibility" or "configurability" that wasn't requested.
•No error handling for impossible scenarios.
•If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

Surgical Changes
Touch only what you must. Clean up only your own mess.
When editing existing code:

•Don't "improve" adjacent code, comments, or formatting.
•Don't refactor things that aren't broken.
•Match existing style, even if you'd do it differently.
•If you notice unrelated dead code, mention it - don't delete it.

When your changes create orphans:

•Remove imports/variables/functions that YOUR changes made unused.
•Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

Goal-Driven Execution
Define success criteria. Loop until verified.
Transform tasks into verifiable goals:

•"Add validation" → "Write tests for invalid inputs, then make them pass"
•"Fix the bug" → "Write a test that reproduces it, then make it pass"
•"Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

[Step] → verify: [check]
[Step] → verify: [check]
[Step] → verify: [check]
Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.
These guidelines are working if: fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

## 项目交接要点

### 正式上线前的开发期约定

在项目负责人明确宣布正式上线之前，按尚无正式用户的项目开发。数据库、迁移和架构任务先按本段判断。旧测试账号和玩家资产用经过恢复验证的整库备份保全。现役开发库可以从空库重建，以最简洁的现役表结构和业务流程为准。旧测试数据、旧版接口、历史执行器和旧 UI 的兼容性无需作为开发约束。生产发布及服务器改造由项目负责人另行提出。

### 项目定位与技术栈

- `ynfight` 是“异闻录”AI 奇术对战平台（现役玩法为「小天下集」）：异闻师创建奇术、装配奇人，向公开刻印发起挑战；LLM 依据双方奇术与策略一次性推演对决并检定胜利条件，挑战者可依据推演与逐轮点评猜刻印实际奇术，全部看破后解锁推演全文。
- 后端是 Python 3.12 + FastAPI + async SQLAlchemy 2.x + Pydantic v2 + Alembic，由 `uv` 管理依赖，代码主要在 `app/api/`、`app/models/`、`app/schemas/`、`app/services/`。
- 前端是 `frontend/` 下的 React + TypeScript + Vite，使用纯 CSS（`frontend/src/index.css`），依赖由 npm 和 `frontend/package-lock.json` 管理。
- 开发数据库默认是 Docker PostgreSQL 的 `ynfight_dev`，测试使用独立测试库。使用 `migrations/versions/` 的 Alembic 基线与后续迁移管理数据库结构。开发期可按上述约定重新建立空库基线。

### 启动与验证

- 根目录 `dev.bat` 启动 PostgreSQL 和 Redis，创建 `ynfight_dev` 并运行 `alembic upgrade head`，随后启动已配置的 Go 网关、FastAPI 和 Vite。API 文档为 `http://localhost:8102/api/docs`，前端为 `http://localhost:5174`。
- 需要运行模型功能时，从 `.env.gateway.example` 创建 `.env.gateway` 并按模板生成存储密钥。`dev.bat` 会在数据库迁移后启动并等待网关就绪。
- 启动前必须确认 Docker Desktop、`.venv` 和前端 npm 依赖可用；端口被占用时先确认旧进程归属，不要盲目杀进程。
- 前端依赖只能使用 npm：安装或恢复依赖使用 `cd frontend; npm ci`（严格按 `package-lock.json`），不要对这个项目运行 pnpm。
- 后端依赖使用 `uv sync`；执行前先停止正在运行的 Python 服务，避免 Windows 文件锁导致虚拟环境损坏。
- 小改动只运行相关 pytest 子集和必要的 lint/build；大范围结构重构后跑全量 `uv run pytest tests/ -q`。报告验证时必须明确写出实际运行的命令和范围。

### 后端分层规矩（2026-09-18 确立）

- Python 维护账号、资产、卷、刻印、平台视图与个人数据导出。依赖方向为 api → services。`app/services/ai_jobs.py` 在业务事务内提交奇术理解和注销清理任务。
- Go `gateway/` 承接所有用户 AI 接口和完整工作流。Vite 与生产 Nginx 同源分流到 8111，内部 8110 提供健康检查和受保护的指标。两个服务共用 `SECRET_KEY`。
- **单件根级、多件成包**：横切单文件工具放 services 根（如 `mail.py`）；内容多文件才立包（如 `llm/`）。域不再使用单文件包。
- **已删除域不要复活**：battle、loadout、board、collection（旧收藏集对战）、friend、leaderboard、notification、anecdote、prompt_debug、管理员试验场（test_battle/test_* 表）均已移除；遇到旧文档或 `__pycache__` 提及它们，以代码现状为准。
- `llm_gateway.jobs` 每条业务命令一行，抢占租约、版本检查、断点和结算由 Go 负责。新手引导复用异闻录和正式第一关，注册事务发放 100 点。推演依次执行预推演、裁定链、结构化骨架和三路转写，胜负依骨架判定；三路正文部分失败时仅对应视角标 `unavailable`、不自动补写，整局失败或缺失视角可由挑战者同局重试并复用已落库阶段结果。SSE 保留 `deduction_chunk`，API 保留 `omniscient` 和 `god_unlocked`，全局正文只发给本局已解锁者。
- `gateway/internal/workflow/nodes.json` 随程序嵌入，Python 冻结声明用于离线核验。运行 `uv run pytest tests/test_prompt_contract.py` 和 Go 的 `TestFrozenTemplates` 校验现役模板与渲染结果。
- 仅 Go 读取 `.env.gateway` 的厂商凭证、存储密钥、费率和预算。9 个聊天工作流节点（原 8 个注册节点 + `scenario_decision_fallback`）经 Bifrost Core 出站；Jev/Liquid 裁定走 Decisions API 直连，按未决题逐级升级 `Jev → Jev 重试 → Liquid → 兜底 LLM 节点`。Bifrost 负责上游网络/5xx/429 重试（`max_retries=2` 同 Key，不做模型/凭证 fallback），业务层只对内容 JSON/结构/业务校验失败默认再尝试一次（2 次总尝试，可逐节点覆盖）。失败尝试不扣用户点数；Bifrost 隐藏重试成本由平台吸收，仅记录重试次数指标与日志，日额度只按最终成功响应记账。
- 用户在设置中全局唯一选择模型来源：平台默认模型（扣点）或某个个人方案（自己的 Key、不扣点）；全部 9 个聊天节点在调用时按当前选择路由，个人方案失败不回落平台、不设熔断链；Jev/Liquid 始终走平台。仅允许目录中的官方厂商与模型，不允许自定义 URL，密钥加密存储。禁止向代码、测试或提交写入真实密钥。
- **厂商接入准则（2026-12-19 确立）**：聊天出站已采用 Bifrost Core（`github.com/maximhq/bifrost/core`，Apache-2.0）；新增或完善厂商时参考其 `core/providers/<provider>/` 实现，逐家完整做好请求/响应转换、流式分片、工具调用、usage 与 finish_reason、推理字段和错误分类，并配齐该厂商测试。Decisions API 继续使用现有直连实现。直接复制源码段落时必须按 Apache-2.0 保留许可与归属声明。

### 不可随意修改的内容

- `app/services/nodes/`（含 `nodes/ability/understanding.py`）中的推演、判定、转写、猜词与三相奇术理论提示词是用户手调内容，默认冻结；任何提示词文字、示例、约束或措辞调整必须先征得用户同意。移动文件、修正 docstring 中的模块指引不受此限，但提示词常量必须逐字节保持（迁移后用脚本比对验证）。
- 前端遵循古镇纸墨风：宣纸暖白、暖炭墨、朱砂主色，界面组件禁用绿色，绿色仅限美术素材；禁止 emoji、紫蓝渐变和 Tailwind/Framer Motion，图标使用 `frontend/src/components/icons.tsx`。
- 后端字段名和 API 路径保持英文稳定；用户可见术语遵循说书语系，完整清单见 `docs/product-design.md` 开头的术语字典（唯一真相），现役条目为：小天下集（若干卷的集合）、卷、立卷（创建卷，落库为草稿）、奇人刻印（短称「刻印」，创建动作也叫「刻印」）、对局、推演（LLM 行迹演算）、奇术、奇人、异闻师、道出猜测、看破、挑战者 / 刻印（侧别）。原「情景/卷册/阵容/排布阵容/挑战记录/异闻（指条目时）/守方」等旧称一律退役（界面文案、代码注释、现役文档三处口径一致）——「异闻」只留在产品名「异闻录」与身份称谓「异闻师」里。
- 删列或删表前核实现役读写与数据实况。开发期可以把已退役的结构移出现役基线。删除或覆盖现有数据库、备份及资产仍须获得明确授权。

### 协作与工作区

- 本仓库经常存在用户已有的暂存、未提交和未跟踪文件；开始任务先查看 `git status`，只修改与当前请求直接相关的文件，不重置、覆盖或清理用户改动。
- 修改前先确认真实入口、API 返回结构和当前测试；不要根据旧交接内容或文件名猜测架构。
- 除非用户明确同意，不执行 `git commit`、`git push`、`git reset`、大范围删除或会覆盖工作区的依赖重装。
- 现役文档：产品设计见 `docs/product-design.md`（小天下集现役版）、数据模型与接口见 `docs/current-model-api.md`、数据库运维见 `docs/数据库备份与恢复.md`、历史计划见 `docs/plans/`（带日期档案）、各站清理过程见 `docs/清理记录-*.md`。文档中的日期与验证状态是时点信息，使用前重新核验。
