"""Guess / verify chain metadata, part 1: pair lane."""

from __future__ import annotations

from meta_common import info_lines, llm_node, plain_node
from samples import ABILITY_PAIR

NODES = [
    plain_node(
        nid="src_guess",
        kind="source",
        label="道出猜测",
        sub="guess job · 每次 ≤32 条",
        kicker="猜词 · 输入",
        summary="挑战者提交一段自然语言猜测（≤1000 字）；Go 扣一次次数并创建 guess job，按原子 × 未看破奇术派发配对。",
        x=44,
        y=756,
        w=150,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("入口", "beginGuess(verify=false) → llm_gateway.jobs(kind=guess)"),
                ("拆分", "splitAtoms(text) 按 [\\n，,；;、] 切分，去首尾空白与句号，跳过空串"),
                ("上限", "原文 ≤1000 字；拆分后 ≤32 条原子，否则 400"),
                ("持久化", "guess_rounds 追加本轮记录（atoms、matches 为空）"),
            ),
            "code": "newGuessAtoms(text)  // gateway/guess.go:29",
        },
    ),
    plain_node(
        nid="split_atoms",
        kind="process",
        label="拆分原子",
        sub="splitAtoms(text)",
        kicker="格式化 · 输入",
        summary="把一段猜测按中文 / 英文标点拆成独立原子猜测，逐条编号后与每门待定奇术分别配对。",
        x=224,
        y=756,
        w=150,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("切分符", "[\n，,；;、]"),
                ("清理", "去掉每条首尾空白，再剥掉首尾的 。．."),
                ("编号", "index 从 1 开始；为每条原子 × 每门未看破奇术生成一个 guess_pair 任务"),
            ),
            "request": "输入：\"他的剑能斩出月牙形的光，只在满月下有效。伤口一直不长好\"",
            "response": (
                "[\n"
                "  { \"index\": 1, \"text\": \"他的剑能斩出月牙形的光\" },\n"
                "  { \"index\": 2, \"text\": \"只在满月下有效\" },\n"
                "  { \"index\": 3, \"text\": \"伤口一直不长好\" }\n"
                "]"
            ),
            "note": "原文如果为空或拆分后为 0 条，提交阶段直接 400「猜词不能为空」。",
        },
    ),
    llm_node(
        nid="guess_pair",
        label="原子 × 奇术配对",
        kicker="猜词 · 判定",
        summary="对一条原子猜测与一门实际奇术做四态判定：是 / 否 / 部分是 / 不能确定；结果作为该奇术累计线索。",
        x=408,
        y=744,
        w=228,
        h=96,
        group="g_guess",
        inputs={
            "item_text": {
                "origin": "splitAtoms 拆出的原子文本",
                "builder": 'str(atoms[ai], "text")',
                "ref": "gateway/guess.go:241-244",
                "format": "原样传入一条原子的 text（已去首尾标点）。",
                "sample": "他的剑能斩出月牙形的光",
            },
            "ability": {
                "origin": "该门实际奇术（绝密，仅供内部比对）",
                "builder": 'str(arts[ci], "name") + "：" + str(arts[ci], "effect")',
                "ref": "gateway/guess.go:219-243",
                "format": "`名称：效果` 单行拼接；不包含详细解释（detail）。",
                "sample": ABILITY_PAIR,
            },
            "existing": {
                "origin": "该门奇术在本轮之前累计的 matched 线索",
                "builder": "values(c.matched) 逐条 `- {v}` · gateway/guess.go:180-190",
                "ref": "gateway/guess.go:180-190",
                "format": "每条线索一行 `- 线索`；为空时传「（暂无）」。同一轮内并行任务读取的是提交时的快照。",
                "sample": "- 他的剑会发出月牙形的光\n- 好像和月光有关",
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → {text, verdict, reason}",
            "validate": "verdict 必须是 是 / 否 / 部分是 / 不能确定 之一，否则内容重试。",
            "normalize": "失败时 status=failed 且 verdict 记「不能确定」，附 failure_reason；成功时 status=complete 并写入 matches。",
            "consumers": [
                {"node": "guess_summary", "how": "逐奇术累计 matched 线索，成为下一轮 {existing}"},
                {"node": "guess_verify", "how": "评论与轮次进入 chatLog，成为检定 {history}"},
            ],
            "failure": "单条失败不阻塞其他原子 / 奇术；整轮失败保留记录并退还一次次数。",
        },
        schedule=[
            ("触发", "guess job：每条原子 × 每门未看破奇术各一个任务"),
            ("并发", "4 个 worker 消费任务队列，结果逐项提交"),
            ("step", "pair:{atomIndex}:{cardIndex}"),
            ("提示词", "单条 user 消息，无 system、无 tool 参数以外的配置（temperature 为空）"),
        ],
        prompt_note="没有 system 消息；所有约束写在单条 user 正文里。reason 字段仅供内部调试，不展示给玩家。",
    ),
    plain_node(
        nid="guess_summary",
        kind="process",
        label="线索写回",
        sub="matched → existing",
        kicker="猜词 · 汇总",
        summary="把本轮所有原子×奇术的配对结果按奇术汇总写入记录，并生成下一轮的 existing 与评论。",
        x=670,
        y=756,
        w=200,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("写入", "每条 match 写入该奇术的 matched 列表（带 text、verdict、轮次）"),
                ("评论", "按原子聚合点评，供挑战者查看与计数"),
                ("下一轮", "下一轮 guess job 的 existing 读取累计 matched；guess_pair 每轮看到的是提交时快照"),
                ("失败处理", "整轮失败保留失败记录并退还一次次数"),
            ),
        },
    ),
    plain_node(
        nid="src_verify",
        kind="source",
        label="发起检定",
        sub="verify job · 逐门",
        kicker="猜词 · 输入",
        summary="挑战者在已有猜测记录后发起检定；Go 取全部轮次记录与每门未看破奇术，创建 verify job。",
        x=44,
        y=956,
        w=150,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("入口", "beginGuess(verify=true) → llm_gateway.jobs(kind=verify)"),
                ("前置", "guess_rounds 至少一轮，否则 400「请先道出猜测」"),
                ("范围", "只看 cracked != true 的奇术；关卡询问（kind=inquiry）复用同一条判定"),
                ("持久化", "verify_in_flight 置位，完成后写回 cracked / missing"),
            ),
        },
    ),
    plain_node(
        nid="pending_cards",
        kind="process",
        label="过滤待定奇术",
        sub="cracked != true",
        kicker="格式化 · 输入",
        summary="列出尚未看破的奇术，为每门各派发一次 guess_verify；历史轮次按该奇术的点评列重组成 chatLog。",
        x=224,
        y=956,
        w=150,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("过滤", "card.cracked == true 的奇术跳过；检定只为每门待定奇术生成一个任务"),
                ("历史", "chatLog(rounds, cardIndex+1)：只取 comments 中 index == 奇术序号的点评条目"),
                ("并发", "与 guess_pair 相同，4 个 worker 消费任务队列"),
            ),
        },
    ),
    llm_node(
        nid="guess_verify",
        label="是否看破检定",
        kicker="猜词 · 检定",
        summary="拿到全部猜测与点评记录后，逐门判断用户是否已说中足以识别该奇术的核心机制。",
        x=408,
        y=944,
        w=228,
        h=96,
        group="g_guess",
        inputs={
            "history": {
                "origin": "guess_rounds 全部轮次中，与这门奇术对应的猜测与点评",
                "builder": "chatLog(rounds, cardIndex+1) · gateway/guess.go:100-118",
                "ref": "gateway/guess.go:100-118, 226",
                "format": "逐轮多行：\n`第 {n} 轮`\n`猜测：{round.text}`\n`点评：「{原子}」{是|否|部分是|不能确定}；…`（只含该奇术 index 的 comments.items；本轮无点评则省略点评行）",
                "sample": (
                    "第 1 轮\n猜测：他的剑能斩出月牙形的光，只在满月下有效\n"
                    "点评：「他的剑能斩出月牙形的光」是；「只在满月下有效」部分是\n"
                    "第 2 轮\n猜测：被砍中的伤口一直不长好\n点评：「伤口不会愈合」是"
                ),
            },
            "ability": {
                "origin": "该门实际奇术（绝密判定依据）",
                "builder": 'str(arts[ci], "name") + "：" + str(arts[ci], "effect")',
                "ref": "gateway/guess.go:219-226",
                "format": "`名称：效果` 单行拼接；不包含 detail。",
                "sample": ABILITY_PAIR,
            },
        },
        output={
            "parse": "tool_calls[0].function.arguments → JSON.parse → {cracked, missing}",
            "validate": "cracked 必须存在（Go 用 *bool 判空）；missing 缺失时按空串。",
            "normalize": "cracked=true → missing 清空；cracked=false → 保留 missing（缺失类别提示）；失败时 missing=「检定失联，请稍后重试。」并标 valid=false。",
            "consumers": [
                {"node": "verify_result", "how": "写回 cracked_cards 与 round 记录"},
                {"node": "deliver_battle", "how": "全部奇术看破 → text_unlocked=true，解锁全局正文"},
            ],
            "failure": "单门失败只影响该门（valid=false，missing 提示重试）；inquiry 任务失败保留原结果与次数。",
        },
        schedule=[
            ("触发", "verify job（或关卡 inquiry）：每门未看破奇术各一次"),
            ("并发", "4 个 worker，逐门提交；与 guess_pair 相同的任务循环"),
            ("step", "verify:{cardIndex}"),
            ("提示词", "单条 user 消息，无 system；rejected 时由服务端补 missing 文案"),
        ],
        prompt_note="没有 system 消息；判定尺度示例都在 user 正文里。唯一输出 cracked / missing，missing 不得泄露实际答案。",
    ),
    plain_node(
        nid="verify_result",
        kind="process",
        label="写回检定",
        sub="cracked_cards · text_unlocked",
        kicker="猜词 · 汇总",
        summary="把每门奇术的 cracked / missing 写回进度；全部奇术看破时解锁全局正文。",
        x=670,
        y=956,
        w=200,
        h=72,
        group="g_guess",
        info={
            "lines": info_lines(
                ("写回", "scenario_roster_progress.cracked_cards：cracked、missing、valid"),
                ("解锁", "全部奇术 cracked → scenario_challenge_runs.text_unlocked=true（revision 不变时）"),
                ("视图", "挑战者解锁后可见全局正文与 SSE deduction 事件"),
                ("失败", "检定失联时 valid=false，玩家可重试，原结果与次数保留"),
            ),
        },
    ),
]
