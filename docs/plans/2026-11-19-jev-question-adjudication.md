# 预推演分支终审 + 结构化推演骨架 + 三段隔离转写

- 状态：✅ 代码与测试已完成（2026-11-19）；真实 Jev/Liquid 冒烟已通过，线上观测待做
- 迁移 head：`a7b8c9d0e1f2`（新增 `adjudication_json` / `deduction_json`）

## 背景

旧方案用「逐对裁定 + 战场裁定书」解决裁定不一致，但裁定链路深、逐对裁定可能遗漏多奇术叠加后的全局矛盾，且推演节点直接写正文使侧视角隔离依赖事后检测。

本方案改为：预推演节点先读完整双方信息，按时间顺序预演战斗，列出所有会改变过程或结果的分支多选；Jev 对每个多选直接取最高概率分支（拒答/缺失交 Liquid 重试）；推演节点只产结构化骨架与最终胜负；全局/挑战者/刻印三段正文由转写阶段三次隔离调用生成。

## 定案决策

- 预推演节点（`scenario_pre_deduction`）只摆分支，不做裁定；每个问题统一为多选题，选项文本直接写该分支下发生什么、对谁有利、是否直接导致胜负。
- 问题数量不限，不设类型/覆盖度门槛；唯一准则是“全部答完即可锁定整场战斗”。
- Jev 对每个多选题直接取最高概率分支，不设置信阈值；拒答/缺失/非法分支交 Liquid 重试；仍失败标 `unresolved`。
- Jev 的裁定规则由维护者手写，放在 `app/services/ability/adjudication.py` 的 `JEV_ADJUDICATION_RULES`（默认空）；预推演提示词不承载凭证裁定/绝对词降级理论。
- 最终判定由 `scenario_battle_skeleton` 的 `outcome` 决定：非对称玩法只问挑战者是否达成胜利条件，达成 `achieved`，未达成/平局/僵持/难分伯仲/双方同时失败均 `failed`；未决分支不得作为胜负依据。
- 删除 `scenario_goal_judgement`；旧数据不做兼容；旧逐对/战场裁定代码保留一版回滚但不接主链路。
- `narration_guard` 的检测/重写/逐句清理已从主链路移除；模块与测试保留供回滚，侧视角隔离改为依靠侧大纲裁剪与转写提示词约束。

## 新链路

```
prepare:
  scenario_pre_deduction（预演战斗，列分支多选）
  -> decide(model=primary)（Jev 每个多选取最高）
  -> 未决/拒答题 decide(model=challenger)（Liquid）
  -> adjudication_json，status=active

action -> resolving -> deduction:
  scenario_battle_skeleton（outcome achieved/failed、reason、主大纲 outline、challenger_outline、guardian_outline）
  -> deduction_json
  -> dispatch narration

narration（三路并发）:
  scenario_narration_global（全知，流式 deduction_chunk）
  scenario_narration_challenger（现有冻结提示词，隔离输入）
  scenario_narration_guardian（现有冻结提示词，隔离输入）
  -> deduction_text + narration_texts + narration_done
  -> 结算

settle:
  achieved = deduction_json.outcome == "achieved"
  reason = deduction_json.reason
```

## 数据

`ScenarioChallengeRun` 新增：

- `adjudication_json`：预推演分支问题、Jev/Liquid 原始答案、逐题 `resolved_by`、`source`、模型版本、`unresolved`、给推演读的 `rendered`。
- `deduction_json`：`outcome`（achieved/failed）、`reason`、主战斗大纲 `outline`、挑战者视角大纲 `challenger_outline`、刻印视角大纲 `guardian_outline`。三份大纲形式相同，各 3–6 条；侧大纲由推演节点自行遮掩对方机制。

两列均为内部列，不进入 `derived`、不进入 API 响应。`deduction_text` 继续存全局正文。

## Schema

`PreDeductionQuestion`：

- `key`：小写蛇形、唯一。
- `conflict`：一句话说明战斗在这里从哪分叉。
- `instructions`：可独立回答的完整多选问题。
- `options`：分支 key → 分支走向；至少 2 项，描述不能为空。

`PreDeductionQuestionSet`：至少 1 题，key 唯一；无数量上限、无题型/覆盖度要求。

`BattleSkeleton`：`outcome` 二值 achieved/failed（非对称：只判挑战者是否过关）；`reason` 非空；`outline`、`challenger_outline`、`guardian_outline` 各 3–6 条，三者形式相同、同一场战斗、结局一致；侧大纲不得含对方奇术名/机制/判定过程。

## 验证

- `uv run pytest tests/ -q`：全过（2026-11-19）。
- `uv run ruff check <changed files>`：通过。
- `uv run alembic check`：模型与库结构零漂移。
- 真实冒烟：Jev 取最高分支，Liquid 接住未决题，`source=jev+liquid`。
- 单测覆盖：预推演 schema（数量/类型无门槛）、最高概率分支、Liquid 只重试未决题、双模型失败降级、Jev 规则前缀、骨架 schema、恢复续跑、SSE 侧别隔离与结算。

## 已知风险

- 预推演分支覆盖度不足时，Jev 只能在高概率分支里选，可能锁定错误走向；需要与历史对局人工对照调优。
- 没有 judge 后，推演 outcome 没有独立复核；靠 schema 校验 + 提示词约束 + 抽样人工对照。
- 全局正文到达时间比旧推演晚（多一次结构化骨架），占位动画停留更久。
- 旧逐对/战场裁定保留代码但不再调用；回滚时 judge 已删，只靠 battle ruling 哨兵结算。
