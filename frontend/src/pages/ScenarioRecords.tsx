import { useQuery } from "@tanstack/react-query";
import { scenarioQuery } from "../scenarioQueries";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useChallenge } from "../useChallenge";
import { useInkFailure } from "../useInkFailure";
import { RetryChallenge } from "../components/RetryChallenge";
import type { ChallengeContext } from "./ScenarioRosterDetail";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { SealStamp } from "../components/Ornaments";
import { ScenarioManuscript } from "../components/ScenarioNarrative";
import PageShell, { type BackButtonProps } from "../components/PageShell";
import { isInProgress, type ScenarioHistoryItem } from "../scenarioModel";
import { formatShortDateTime } from "../datetime";
import "./Yiwenlu.css";
import "./ScenarioRecords.css";

const narrow = window.matchMedia("(max-width: 760px)");
function onResize(listener: () => void) {
  narrow.addEventListener("change", listener);
  return () => narrow.removeEventListener("change", listener);
}

const verdictOf = (item: ScenarioHistoryItem): { text: string; tone: string } => {
  if (isInProgress(item.status)) return { text: "尚未成卷", tone: "is-pending" };
  if (item.status === "failed") return { text: "未能成卷", tone: "is-void" };
  return item.won ? { text: "胜", tone: "is-won" } : { text: "负", tone: "is-lost" };
};

export default function ScenarioRecords() {
  const { scenarioSlug, rosterId, levelId } = useParams();
  const archive = !levelId && !rosterId;
  const path = archive ? "/auth/me/records" : levelId ? `/levels/${levelId}` : `/scenarios/${scenarioSlug}/rosters/${rosterId}`;
  const [params, setParams] = useSearchParams();
  const { data: context, error: contextError } = useQuery(scenarioQuery<ChallengeContext>(path));
  const selected = params.get("run");

  // 只列当前访问者自己的对局。刻印作者在此看到的自然只有自己的试炼局——
  // 他人来打的战绩不对作者开放（作者视角只有刻印正文，见后端 challenge_detail）。
  const items = context?.my_challenges ?? [];
  const mobile = useSyncExternalStore(onResize, () => narrow.matches);
  const current = items.find(item => item.id === selected) ?? (mobile && !selected ? undefined : items[0]);
  const activeId = current?.id;
  const { data: detail, isLoading: loadingDetail, error: detailError } = useChallenge(activeId);
  const inkFailure = useInkFailure(detail?.failure_reason === "insufficient_points");
  const rail = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLElement>(null);
  const scroll = useRef(0);
  useEffect(() => {
    if (!mobile) return;
    if (selected) paper.current?.focus({ preventScroll: true });
    else if (rail.current) rail.current.scrollTop = scroll.current;
  }, [selected, mobile]);
  const error = contextError?.message || detailError?.message;
  if (!context)
    return error ? <p className="err">{error}</p> : <div className="skeleton" style={{ height: 320 }} />;

  const backHref = `${path}?pair=23`;
  // 视角按当前这场 challenge 的 viewer_role 定：owner 只表示「你是不是这套刻印的作者」，
  // 自己打自己的刻印会是 both，推演与双方正文一起呈。
  const own: "challenger" | "guardian" | "both" =
    detail?.viewer_role === "both" ? "both" : detail?.viewer_role === "owner" ? "guardian" : "challenger";
  const ownLabel = own === "guardian" ? detail?.roster.character_name ?? "" : detail?.challenger.character_name ?? "";
  const inProgress = detail ? isInProgress(detail.status) : false;

  const back: BackButtonProps = selected && mobile
    ? { onClick: () => setParams({}, { replace: true }), label: "返回记录名册" }
    : archive ? { to: "/me", label: "返回个人页" } : { to: backHref, label: "返回线索与记录" };

  return <PageShell width="wide" title={`${archive ? "小天下集" : context.scenario.name} · 往期记录`} back={back}>
    {!items.length ? <p className="empty">暂无记录</p> : (
      <div className="codex__body run-reader" data-reading={!!selected}>
        <nav className="codex__rail" aria-label="对局名册">
          <h2>{archive ? "我的对局" : context.roster.character_name}<small>共 {items.length} 局</small></h2>
          <div className="codex__list" ref={rail}>
            {items.map(item => {
              const open = item.id === activeId;
              const verdict = verdictOf(detail?.id === item.id ? { ...item, status: detail.status, won: detail.won } : item);
              return <button key={item.id} className={`codex__item${open ? " is-active" : ""}`}
                aria-current={open ? "true" : undefined}
                onClick={() => {
                  scroll.current = rail.current?.scrollTop ?? 0;
                  setParams({ run: item.id }, { replace: !!selected });
                }}>
                <span className="codex__item-body">
                  <time>{formatShortDateTime(item.created_at)}</time>
                  <b className="codex__item-name">{item.challenger_character_name || "未知挑战者"}</b>
                  <span className="codex__item-meta">{item.strategy || "自行应对"}</span>
                </span>
                <span className={verdict.tone}>{verdict.text}</span>
              </button>;
            })}
          </div>
        </nav>
        <article className="codex__sheet" key={activeId} tabIndex={-1} ref={paper} aria-label="对局正文">
          {loadingDetail && <div className="skeleton" style={{ height: 220 }} />}
          {detail && <>
            <header>
              <h2>{detail.challenger.character_name}</h2>
              <time>{formatShortDateTime(current?.created_at)}</time>
              {detail.won != null && <SealStamp char={detail.won ? "胜" : "负"} size={34} />}
            </header>
            {!archive && inProgress && <Link className="btn btn-primary" to={`${path}/battle?run=${detail.id}`}>继续对局</Link>}
            {inkFailure ? <p className="err">{inkFailure}</p>
              : detail.status === "failed" && <p className="err">本局推演未能完成。</p>}
            {!archive && <RetryChallenge run={detail} />}
            <ScenarioManuscript messages={detail.messages} own={own} ownLabel={ownLabel}
              guardianLabel={detail.roster.character_name} narrationStatus={detail.narration_status}
              title="本场推演" emptyText={inProgress ? "推演中" : "暂无正文"} />
            {detail.derived?.reason && <p className="run-reason">{detail.derived.reason}</p>}
          </>}
          {error && <p className="err" role="alert">{error}</p>}
        </article>
      </div>
    )}
  </PageShell>;
}
