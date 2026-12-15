import { useQuery } from "@tanstack/react-query";
import { scenarioQuery } from "../scenarioQueries";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import type { ChallengeContext } from "./ScenarioRosterDetail";
import { api } from "../api";
import { streamEvents } from "../sse";
import { BookIcon, ChevronLeftIcon, RefreshIcon } from "../components/icons";
import { ScenarioManuscript, type NarrationStatus } from "../components/ScenarioNarrative";
import { InkWriting } from "../components/InkWriting";
import { BackButton } from "../components/PageShell";
import {
  STAGE_TEXT,
  isInProgress,
  type Message,
  type Stage,
} from "../scenarioModel";

type Challenge = {
  id: string;
  status: string;
  failure_reason?: string;
  created_at?: string;
  is_trial?: boolean;
  scenario: ChallengeContext["scenario"];
  roster: { character_name: string };
  challenger: { character_id?: string; character_name: string };
  messages: Message[];
  won: boolean | null;
  roster_id: string;
  viewer_role?: "challenger" | "owner" | "both";
  god_unlocked?: boolean;
  narration_status?: NarrationStatus;
};

function deductionFailure(reason?: string) {
  if (reason === "budget_exhausted") return "平台日额度已耗尽";
  if (reason === "budget_pending") return "平台额度正在核销，请稍后再试。";
  return "推演未能完成，请重新开始。";
}

const ORDER: Record<Stage, number> = {
  loading: 0,
  thinking: 1,
  views: 2,
  result: 3,
};

export default function ScenarioBattle() {
  const { scenarioSlug, rosterId: publicId, levelId } = useParams();
  const rosterId = levelId || publicId;
  const [params] = useSearchParams();
  const requested = params.get("run");
  const path = levelId ? `/levels/${levelId}` : `/scenarios/${scenarioSlug}/rosters/${rosterId}`;
  const { data: context, error: contextError, refetch, isFetching } = useQuery(scenarioQuery<ChallengeContext>(path));
  const live = context?.my_challenges.find(item => isInProgress(item.status));
  const currentId = context?.my_challenges.find(item => item.id === requested)?.id;
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [stage, setStage] = useState<Stage>("loading");
  const [view, setView] = useState<"draft" | "book">("book");
  const [liveDeduction, setLiveDeduction] = useState(""); // 推演正文原文（已解锁者逐字；未解锁者恒空）
  const [liveOwn, setLiveOwn] = useState("");
  const [liveGuardian, setLiveGuardian] = useState(""); // 自己打自己的刻印时，刻印正文同步落墨
  const [streamRetry, setStreamRetry] = useState(0);
  const [error, setError] = useState("");
  // 载入当前回合并订阅实时行迹
  useEffect(() => {
    if (!currentId) {
      setChallenge(null);
      setStage("loading");
      return;
    }
    let alive = true;
    setChallenge(null);
    setStage("loading");
    api<Challenge>(`/scenario-challenges/${currentId}`)
      .then((data) => {
        if (!alive) return;
        setChallenge(data);
        const next: Stage = data.status === "won" || data.status === "lost" ? "result" : "thinking";
        setStage((current) => (ORDER[next] >= ORDER[current] || current === "loading" ? next : current));
        if (data.status === "failed") {
          setError(deductionFailure(data.failure_reason));
          setView("draft");
          return;
        }
        setView("book");
      })
      .catch((cause: Error) => alive && setError(cause.message));
    return () => {
      alive = false;
    };
  }, [currentId]);

  useEffect(() => {
    if (!currentId) return;
    const controller = new AbortController();
    let alive = true;
    let terminal = false;
    let retryTimer: number | undefined;
    const generations = new Map<string, { id: string; sequence: number }>();
    const reconnect = () => {
      if (alive && !terminal)
        retryTimer = window.setTimeout(() => setStreamRetry((value) => value + 1), 1500);
    };
    void streamEvents(
      `/scenario-challenges/${currentId}/stream`,
      {
        onEvent: (event) => {
          if (!alive) return;
          if (typeof event.generation === "string" &&
            /^(deduction|narration)_(chunk|reset|snapshot)$/.test(event.type)) {
            const key = event.type.split("_")[0] + ":" + event.side;
            const sequence = Number(event.sequence ?? -1);
            const previous = generations.get(key);
            if (previous && (event.generation < previous.id ||
              (event.generation === previous.id && sequence >= 0 && sequence <= previous.sequence))) return;
            generations.set(key, { id: event.generation, sequence });
          }
          if (event.type === "deduction_reset") {
            setLiveDeduction("");
            return;
          }
          if (event.type === "narration_reset") {
            if (event.side === "guardian") setLiveGuardian("");
            else setLiveOwn("");
            return;
          }
          if (event.type === "deduction_chunk") {
            // 推演只有一条、side 恒为 challenger；服务端已按订阅侧过滤，收到即该看
            setLiveDeduction((current) => current + String(event.text ?? ""));
            setStage((current) => (ORDER["thinking"] >= ORDER[current] ? "thinking" : current));
          } else if (event.type === "deduction_snapshot") {
            // 断线重连补发：服务端累计正文整体替换（推演先于叙述，故先于 narration_snapshot 到达）
            setLiveDeduction(String(event.text ?? ""));
            setStage((current) => (ORDER["thinking"] >= ORDER[current] ? "thinking" : current));
          } else if (event.type === "narration_snapshot") {
            // 断线重连补发：服务端累计全文整体替换（修复重连后中间缺段/叙述重流叠字）
            const text = String(event.text ?? "");
            if (event.side === "guardian") setLiveGuardian(text);
            else setLiveOwn(text);
            setStage((current) => (ORDER["views"] >= ORDER[current] ? "views" : current));
          } else if (event.type === "narration_chunk") {
            // 缓冲按 side 存；渲染时再按本局视角取（both 两条都要）
            const text = String(event.text ?? "");
            if (event.side === "guardian") setLiveGuardian((current) => current + text);
            else setLiveOwn((current) => current + text);
            setStage((current) => (ORDER["views"] >= ORDER[current] ? "views" : current));
          } else if (event.type === "turn") {
            const turn = event.turn as Message;
            setChallenge((current) =>
              current && current.messages.some((message) => message.created_at === turn.created_at)
                ? current
                : current
                  ? { ...current, messages: [...current.messages, turn] }
                  : current,
            );
            setLiveDeduction("");
            setLiveOwn("");
            setLiveGuardian("");
          } else if (event.type === "error") {
            // 流已判死：先停重连，再退回操作台让玩家带着原策略重试
            terminal = true;
            setError(String(event.message ?? "推演未能完成"));
            setStage("loading");
            setView("draft");
            setChallenge((current) => current ? {
              ...current, status: "failed",
              failure_reason: typeof event.failure_reason === "string" ? event.failure_reason : undefined,
            } : current);
          } else if (event.type === "done") terminal = true;
        },
        onClose: reconnect,
      },
      controller.signal,
    ).catch(reconnect);
    return () => {
      alive = false;
      controller.abort();
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [currentId, streamRetry]);

  // 回合终局后刷新记录列表（记录阅读页里应立刻出现这一场）
  const runStatus = challenge?.status ?? "";
  const narrationRetrying = Object.values(challenge?.narration_status ?? {}).includes("retrying");
  useEffect(() => {
    if (runStatus === "won" || runStatus === "lost" || runStatus === "failed")
      void refetch();
  }, [runStatus, refetch]);

  // 检定完成后重新读取本局的授权视角，不重启推演流。
  const allCracked = !!context?.my_progress?.cracked_cards.length && context.my_progress.cracked_cards.every(card => card.cracked);
  useEffect(() => {
    if (!allCracked || !currentId || (runStatus !== "won" && runStatus !== "lost")) return;
    const controller = new AbortController();
    api<Challenge>(`/scenario-challenges/${currentId}`, { signal: controller.signal })
      .then(data => setChallenge(current => current?.id === data.id ? data : current))
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [allCracked, currentId, runStatus]);

  // 推演和转写补写期间轮询持久化状态，正文由 SSE 推送。
  useEffect(() => {
    if (!currentId || (runStatus !== "resolving" && !narrationRetrying)) return;
    let alive = true;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const data = await api<Challenge>(`/scenario-challenges/${currentId}`);
        if (!alive) return;
        setChallenge(data);
        if (data.status === "failed") {
          setError(deductionFailure(data.failure_reason));
          setView("draft");
          return;
        }
        const next: Stage = data.status === "won" || data.status === "lost" ? "result" : "thinking";
        setStage((current) => (ORDER[next] >= ORDER[current] || current === "loading" ? next : current));
      } catch {
        // 静默：网络抖动下轮再试
      }
      if (alive) timer = window.setTimeout(() => void tick(), 2000);
    };
    timer = window.setTimeout(() => void tick(), 2000);
    return () => {
      alive = false;
      if (timer) window.clearTimeout(timer);
    };
  }, [currentId, runStatus, narrationRetrying]);

  if (!context)
    return contextError || error ? <p className="err">{contextError?.message || error}</p> : <div className="skeleton" style={{ height: 320 }} />;

  if (!currentId && isFetching) return <div className="skeleton" style={{ height: 320 }} />;
  if (!currentId && live) return <Navigate to={`${path}/battle?run=${live.id}`} replace />;
  if (!currentId || view === "draft") {
    const characterId = challenge?.challenger.character_id ?? params.get("character");
    const strategy = challenge?.messages.find(message => message.role === "challenger")?.text;
    return <Navigate to={`${path}?pair=34`} replace state={{ characterId, strategy, error }} />;
  }

  const failed = challenge?.status === "failed";
  // 本局视角只认该场 challenge 的 viewer_role；context.viewer_role 仅表示「你是不是这套刻印的作者」，
  // 自己打自己的刻印时两者冲突，拿它判定会把己方正文误当成刻印视角。challenge 未到时才用上下文兜底。
  const viewerRole = challenge?.viewer_role ?? (context.viewer_role === "owner" ? "owner" : "challenger");
  const own: "challenger" | "guardian" | "both" =
    viewerRole === "both" ? "both" : viewerRole === "owner" ? "guardian" : "challenger";
  const challengerLabel = challenge?.challenger.character_name ?? "";
  const ownLabel = own === "guardian" ? context.roster.character_name : challengerLabel;
  const trial = !!challenge?.is_trial;
  const backHref = `${path}?pair=23`;
  const bookScenario = levelId && challenge ? challenge.scenario : context.scenario;

  // 推演没有中间节点可标：占位动画自首字到达即撤（正文接管后不必再演）
  const showVeil = !!currentId && !failed && stage !== "result" && !liveDeduction && !liveOwn && !liveGuardian;
  // 全破局分三页签：本局尚未落定时，还没进正文的那一页自己演笔墨（与 showVeil 同一条「还在写」）
  const pending = !!currentId && !failed && stage !== "result";
  // 成卷或出错时，在纸页右缘显示旁注卡片。
  const adjourn = (stage === "result" && !!challenge) || !!error;

  return (
    <section className="panel world-story scenario-challenge is-book">
      <BackButton to={backHref} label={levelId ? "返回关卡" : "退出并返回刻印详情"} />
      <header className="scenario-challenge__masthead">
        <div>
          <h1>{bookScenario.name}</h1>
          <p className="muted">{bookScenario.subtitle}</p>
          {challenge?.is_trial && <p className="muted">异闻录试炼 · 不计入统计</p>}
        </div>
        <div className="scenario-challenge__actions">
          {levelId ? (
            <Link className="btn btn-ghost" to={`/levels/${levelId}/records`}>
              <BookIcon size={15} /> 翻阅往期
            </Link>
          ) : (
            <Link className="btn btn-ghost" to={`/scenarios/${scenarioSlug}/rosters/${rosterId}/records`}>
              <BookIcon size={15} /> 翻阅往期
            </Link>
          )}
          <span className={`scenario-stream-status is-${stage}`}>{STAGE_TEXT[stage]}</span>
        </div>
      </header>

      <div className="scenario-book">
        <ScenarioManuscript
          variant="book"
          messages={challenge?.messages ?? []}
          own={own}
          ownLabel={ownLabel}
          guardianLabel={levelId ? challenge?.roster.character_name ?? context.roster.character_name : context.roster.character_name}
          liveText={own === "guardian" ? liveGuardian : liveOwn}
          liveGuardian={own === "both" ? liveGuardian : ""}
          liveDeduction={liveDeduction}
          placeholder={showVeil ? <InkWriting /> : undefined}
          pending={pending}
          narrationStatus={challenge?.narration_status}
          unlocked={!!challenge?.god_unlocked}
          emptyText=""
          runningHead={{ left: bookScenario.name, right: trial ? "异闻录试炼" : "" }}
          folio={{ left: levelId ? "关卡模式" : "小天下集", right: trial ? "— 试 —" : "" }}
        />
        {adjourn && (
          <aside
            className={`scenario-adjourn${
              stage === "result" && challenge ? (challenge.won ? " is-won" : " is-lost") : ""
            }`}
          >
            {stage === "result" && challenge && (
              <span className="scenario-adjourn__seal">{challenge.won ? "胜" : "败"}</span>
            )}
            {error && <p className="err">{error}</p>}
            <div className="scenario-adjourn__actions">
              <button className="btn btn-primary" onClick={() => setView("draft")}>
                <RefreshIcon size={14} />
                再战
              </button>
              <Link className="btn btn-ghost" to={backHref}>
                <ChevronLeftIcon size={14} />
                {levelId ? "返回关卡" : "返回"}
              </Link>
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
