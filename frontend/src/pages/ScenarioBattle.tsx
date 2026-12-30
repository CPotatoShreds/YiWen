import { useGuide } from "../guide/context";
import { useQuery } from "@tanstack/react-query";
import { scenarioQuery } from "../scenarioQueries";
import { useEffect, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";
import type { ChallengeContext } from "./ScenarioRosterDetail";
import { rewriting, useChallenge } from "../useChallenge";
import { RetryChallenge } from "../components/RetryChallenge";
import { streamEvents } from "../sse";
import { BookIcon, ChevronLeftIcon, RefreshIcon } from "../components/icons";
import { ScenarioManuscript } from "../components/ScenarioNarrative";
import { InkWriting } from "../components/InkWriting";
import { BackButton } from "../components/PageShell";
import { useInkFailure } from "../useInkFailure";
import {
  STAGE_TEXT,
  isInProgress,
  type Stage,
} from "../scenarioModel";

function deductionFailure(reason?: string) {
  if (reason === "budget_exhausted") return "平台日额度已耗尽";
  if (reason === "budget_pending") return "平台额度正在核销，请稍后再试。";
  return "本局推演未能完成。";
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
  const { data: challenge, error: readError, refetch: refreshRun } = useChallenge(currentId);
  const runStatus = challenge?.status;
  const guide = useGuide();
  useEffect(() => {
    if (guide.step === "battle" && (runStatus === "won" || runStatus === "lost")) guide.go("ask");
  }, [runStatus, guide]);
  const streaming = runStatus === "resolving";
  const [streamStage, setStage] = useState<Stage>("thinking");
  const stage = !challenge ? "loading" : streaming ? streamStage : "result";
  const [view, setView] = useState<"draft" | "book">("book");
  const [liveDeduction, setLiveDeduction] = useState(""); // 推演正文原文（已解锁者逐字；未解锁者恒空）
  const [liveOwn, setLiveOwn] = useState("");
  const [liveGuardian, setLiveGuardian] = useState(""); // 自己打自己的刻印时，刻印正文同步落墨
  const [streamRetry, setStreamRetry] = useState(0);
  const inkFailure = useInkFailure(challenge?.failure_reason === "insufficient_points");
  const error = readError?.message || inkFailure || (runStatus === "failed" ? deductionFailure(challenge?.failure_reason) : "");

  useEffect(() => {
    setLiveDeduction("");
    setLiveOwn("");
    setLiveGuardian("");
    setStage("thinking");
  }, [currentId, streaming]);

  useEffect(() => {
    if (!currentId || !streaming) return;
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
          } else if (event.type === "turn" || event.type === "error" || event.type === "done") {
            terminal = true;
            void refreshRun();
          }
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
  }, [currentId, streamRetry, streaming, refreshRun]);

  // 终局与补写结束后更新名册，检定解锁后重读获准的正文。
  const retrying = rewriting(challenge);
  useEffect(() => {
    if (runStatus && !streaming && !retrying) void refetch();
  }, [runStatus, streaming, retrying, refetch]);
  const cards = context?.my_progress?.cracked_cards;
  const allCracked = !!cards?.length && cards.every(card => card.cracked);
  useEffect(() => {
    if (allCracked && currentId && !streaming) void refreshRun();
  }, [allCracked, currentId, streaming, refreshRun]);

  if (!context)
    return contextError ? <p className="err">{contextError.message}</p> : <div className="skeleton" style={{ height: 320 }} />;

  if (!currentId && isFetching) return <div className="skeleton" style={{ height: 320 }} />;
  if (!currentId && live) return <Navigate to={`${path}/battle?run=${live.id}`} replace />;
  if (!currentId || view === "draft") {
    const characterId = challenge?.challenger.character_id ?? params.get("character");
    const strategy = challenge?.messages.find(message => message.role === "challenger")?.text;
    return <Navigate to={`${path}?pair=34`} replace state={{ characterId, strategy }} />;
  }

  if (readError && !challenge) return <div role="alert">{error}
    <button className="btn btn-ghost" onClick={() => void refreshRun()}>重新读取</button>
  </div>;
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
  // 成卷或出错时，在正文后显示结算操作。
  const adjourn = (stage === "result" && !!challenge) || !!error;

  return (
    <section className="panel world-story scenario-challenge is-book">
      <BackButton to={backHref} label={levelId ? "返回篇目" : "退出并返回刻印详情"} />
      <header className="scenario-challenge__masthead">
        <div>
          <h1>{bookScenario.name}</h1>
          <p className="muted">{bookScenario.subtitle}</p>
          {challenge?.is_trial && <p className="muted">异闻录试炼 · 不计入统计</p>}
        </div>
        <div className="scenario-challenge__actions">
          <Link className="btn btn-ghost" to={`${path}/records`}>
            <BookIcon size={15} /> 翻阅往期
          </Link>
          <span className={`scenario-stream-status is-${stage}`}>{failed ? "未成卷" : retrying ? "补写中" : STAGE_TEXT[stage]}</span>
        </div>
      </header>

      <div className="scenario-book">
        {failed ? <div className="failed-sheet"><h2>{challenge?.challenger.character_name}</h2><p>{challenge?.messages.find(m => m.role === "challenger")?.text}</p></div> : <ScenarioManuscript
          variant="book"
          messages={challenge?.messages ?? []}
          own={own}
          ownLabel={ownLabel}
          guardianLabel={levelId ? challenge?.roster.character_name ?? context.roster.character_name : context.roster.character_name}
          liveText={streaming ? (own === "guardian" ? liveGuardian : liveOwn) : ""}
          liveGuardian={streaming && own === "both" ? liveGuardian : ""}
          liveDeduction={streaming ? liveDeduction : ""}
          placeholder={showVeil ? <InkWriting /> : undefined}
          pending={pending}
          narrationStatus={challenge?.narration_status}
          unlocked={!!challenge?.god_unlocked}
          emptyText=""
          runningHead={{ left: bookScenario.name, right: trial ? "异闻录试炼" : "" }}
          folio={{ left: levelId ? "入世集" : "小天下集", right: trial ? "— 试 —" : "" }}
        />}
        {adjourn && (
          <aside
            className={`scenario-adjourn${
              stage === "result" && !failed && challenge ? (challenge.won ? " is-won" : " is-lost") : ""
            }`}
          >
            {stage === "result" && !failed && challenge && (
              <span className="scenario-adjourn__seal">{challenge.won ? "胜" : "败"}</span>
            )}
            {error && <p className="err">{error}</p>}
            <div className="scenario-adjourn__actions">
              {challenge && <RetryChallenge key={challenge.id} run={challenge} />}
              <button className={challenge?.retryable ? "btn btn-ghost" : "btn btn-primary"} onClick={() => setView("draft")}>
                <RefreshIcon size={14} />
                再战
              </button>
              <Link className="btn btn-ghost" to={backHref}>
                <ChevronLeftIcon size={14} />
                {levelId ? "返回篇目" : "返回"}
              </Link>
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
