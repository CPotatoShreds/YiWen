import { createContext, useContext, useEffect, useState } from "react";
import { Link, Navigate, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import PageShell from "../components/PageShell";
import { GuideNote } from "../components/Guide";
import { returnTo } from "../nav";
import type { Character } from "../types";
import type { LevelDetailData } from "./Levels";

const firstLevel = "71000000-0000-4000-8000-000000000001";
const levelPath = `/levels/${firstLevel}`;
const Replay = createContext({ replay: false, endReplay: () => {} });

export function OnboardingLayout() {
  const { user } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const isGuide = location.pathname === "/onboarding";
  const replayEntry = isGuide && params.get("replay") === "1" && user?.onboarding_status === "done";
  const key = `ynfight-onboarding-replay:${user?.id}`;
  const [replay, setReplay] = useState(() => sessionStorage.getItem(key) === "1");
  useEffect(() => {
    if (replayEntry) {
      sessionStorage.setItem(key, "1");
      setReplay(true);
    }
  }, [key, replayEntry]);
  if (!isGuide && user?.onboarding_status === "pending") {
    return <Navigate to="/onboarding" replace state={{ from: location }} />;
  }
  const active = user?.onboarding_status === "started" || replay;
  const endReplay = () => {
    sessionStorage.removeItem(key);
    setReplay(false);
  };
  return <Replay.Provider value={{ replay: replay || replayEntry, endReplay }}>
    {active && !isGuide && (
      <aside className="onboarding-note" aria-label="新手引导">
        <p>{location.pathname.startsWith("/yiwenlu")
          ? "先写一门奇术，再到奇人篇把它装配给出战奇人。"
          : location.pathname === levelPath
            ? "选好出战奇人。推演结束后，试着从行迹中找线索，道出一次猜测。"
            : location.pathname === `${levelPath}/battle`
              ? "可写下临阵策略。读过推演后，试着在「看破奇术」道出猜测。"
              : "新手引导进行中。"}</p>
        <Link to="/onboarding" className="btn btn-ghost">返回引导</Link>
      </aside>
    )}
    <Outlet />
  </Replay.Provider>;
}

export default function Onboarding() {
  const { user, updateOnboarding } = useAuth();
  const { replay, endReplay } = useContext(Replay);
  const location = useLocation();
  const navigate = useNavigate();
  const pending = user?.onboarding_status === "pending";
  const active = user?.onboarding_status === "started" || replay;
  const [data, setData] = useState<{ level: LevelDetailData; equipped: boolean }>();
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (pending || !active) return;
    const ctrl = new AbortController();
    const read = { signal: ctrl.signal, cache: "no-store" } as const;
    Promise.all([api<LevelDetailData>(levelPath, read), api<Character[]>("/creator/characters", read)])
      .then(([level, people]) => {
        if (!ctrl.signal.aborted) setData({ level, equipped: people.some(person => person.ability_ids.length > 0) });
      })
      .catch((error: Error) => { if (!ctrl.signal.aborted) setLoadError(error.message); });
    return () => ctrl.abort();
  }, [pending, active, reload]);

  async function change(action: "start" | "finish") {
    setBusy(true);
    setActionError("");
    try {
      if (!replay || pending) await updateOnboarding(action);
      if (action === "finish") {
        endReplay();
        const target = returnTo(location.state);
        navigate(target && target !== "/onboarding" ? target : replay ? "/settings" : "/home", { replace: true });
      }
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!pending && !active) return <Navigate to="/home" replace />;
  const latest = data?.level.my_challenges.find(run => run.status === "won" || run.status === "lost");
  const running = data?.level.my_challenges.find(run => run.status === "resolving");
  const cards = data?.level.my_progress.cracked_cards;
  const cracked = !!cards?.length && cards.every(card => card.cracked);
  const complete = !!latest && (cracked || !!data?.level.my_progress.guess_rounds.length);
  return (
    <PageShell width="read" title={pending ? "第一次来异闻录？" : "蓑翁引路"}>
      <section className="level-section onboarding-sheet">
        {pending ? <>
          <GuideNote><p>100 点已放进你的账户。我带你装配奇人，去「山道遇匪」试场推演，再从行迹里猜一猜对手的奇术。</p></GuideNote>
          <div className="level-actions">
            <button className="btn btn-primary" disabled={busy} onClick={() => void change("start")}>第一次玩，开始引导</button>
            <button className="btn btn-ghost" disabled={busy} onClick={() => void change("finish")}>跳过引导</button>
          </div>
        </> : <>
          <ol className="onboarding-steps">
            <li>在异闻录写一门奇术，装配给自己的奇人。</li>
            <li>挑战「山道遇匪」，读完一场推演。</li>
            <li>从行迹中找线索，道出一次猜测。</li>
          </ol>
          {!data && !loadError && <p role="status">正在翻阅进度…</p>}
          {loadError && <p role="alert" className="err">{loadError}</p>}
          {complete && <p>{cracked ? "你已看破对手奇术，可以回读已有对局。" : "已试过推演和猜测。你可以结束引导，也可以继续检定看破。"}</p>}
          <div className="level-actions">
            {loadError && <button className="btn btn-ghost" onClick={() => { setLoadError(""); setReload(n => n + 1); }}>重新读取</button>}
            {data && (complete && latest
              ? <Link className="btn btn-ghost" to={`${levelPath}/battle?run=${latest.id}`}>{cracked ? "回读推演" : "继续看破"}</Link>
              : running || latest || data.equipped
                ? <Link className="btn btn-primary" to={running || latest ? `${levelPath}/battle?run=${(running ?? latest)?.id}` : levelPath}>
                  {running ? "回到对局" : latest ? "道出猜测" : "前往山道遇匪"}
                </Link>
                : <Link className="btn btn-primary" to={`/yiwenlu?p=ability&level=${firstLevel}`}>去异闻录装配奇人</Link>)}
            <button className={`btn ${complete ? "btn-primary" : "btn-ghost"}`} disabled={busy} onClick={() => void change("finish")}>
              {complete ? "结束引导" : "跳过引导"}
            </button>
          </div>
        </>}
        {actionError && <p className="err" role="alert">{actionError}</p>}
      </section>
    </PageShell>
  );
}
