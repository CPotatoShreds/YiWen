import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { GuideNote } from "../components/Guide";
import PageShell from "../components/PageShell";
import { ScenarioManuscript } from "../components/ScenarioNarrative";
import { challengeRequestId } from "../scenarioChallenge";
import type { Message } from "../scenarioModel";

type Scene = { name: string; background: string; rules: string[]; victory_condition: string; opponent: string };
type Practice = {
  ability: { name: string; effect: string; detail: string };
  character_name: string;
  character_bio: string;
  equipped: boolean;
  strategy: string;
};
type Run = {
  id: string;
  status: "draft" | "running" | "failed" | "inquiry" | "complete";
  attempt: number;
  practice?: Practice;
  won?: boolean;
  guided_guess?: string;
  message?: Message;
};

const blank: Practice = {
  ability: { name: "", effect: "", detail: "" }, character_name: "", character_bio: "", equipped: false, strategy: "",
};
const uncached = { cache: "no-store" } as const;

function practiceOptions(storageKey: string) {
  let tab = sessionStorage.getItem(storageKey + ":tab");
  if (!tab) {
    tab = challengeRequestId();
    sessionStorage.setItem(storageKey + ":tab", tab);
  }
  return { ...uncached, headers: {
    "X-Tutorial-Tab": tab, "X-Tutorial-Member": String(!storageKey.endsWith(":guest")),
  } };
}

export default function Tutorial() {
  const { user, initializing } = useAuth();
  const storageKey = `ynfight-tutorial:${user?.id ?? "guest"}`;
  const [scene, setScene] = useState<Scene>();
  const [run, setRun] = useState<Run>();
  const [practice, setPractice] = useState<Practice>(blank);
  const [guess, setGuess] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const nextRun = useRef<string | null>(null);
  const deductionRequest = useRef<string | null>(null);

  useEffect(() => {
    if (initializing) return;
    const ctrl = new AbortController();
    const read = { ...practiceOptions(storageKey), signal: ctrl.signal };
    void (async () => {
      try {
        const intro = await api<Scene>("/tutorial", read);
        if (ctrl.signal.aborted) return;
        setScene(intro);
        const id = sessionStorage.getItem(storageKey);
        if (!id) return;
        const current = await api<Run>(`/tutorial/runs/${id}`, read);
        if (ctrl.signal.aborted) return;
        setRun(current);
        if (current.practice) setPractice(current.practice);
      } catch (cause) {
        if (ctrl.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 404) sessionStorage.removeItem(storageKey);
        else setError((cause as Error).message);
      }
    })();
    return () => ctrl.abort();
  }, [storageKey, initializing, reload]);

  const runId = run?.id;
  const running = run?.status === "running";
  useEffect(() => {
    if (!running || !runId) return;
    const ctrl = new AbortController();
    let timer: number;
    async function poll() {
      try {
        const current = await api<Run>(`/tutorial/runs/${runId}`, { ...practiceOptions(storageKey), signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setRun(current);
        setError("");
        if (current.status !== "running") return;
      } catch (cause) {
        if (ctrl.signal.aborted) return;
        setError((cause as Error).message);
        if (cause instanceof ApiError && cause.status === 404) {
          sessionStorage.removeItem(storageKey);
          setRun(undefined);
          return;
        }
      }
      timer = window.setTimeout(poll, 1500);
    }
    timer = window.setTimeout(poll, 1000);
    return () => { ctrl.abort(); window.clearTimeout(timer); };
  }, [running, runId, storageKey]);

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
      if (cause instanceof ApiError && cause.status === 404 && run) {
        sessionStorage.removeItem(storageKey);
        setRun(undefined);
      }
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    await perform(async () => {
      nextRun.current ??= challengeRequestId();
      const current = await api<Run>("/tutorial/runs", { ...practiceOptions(storageKey), method: "POST", body: JSON.stringify({ request_id: nextRun.current }) });
      sessionStorage.setItem(storageKey, current.id);
      nextRun.current = null;
      deductionRequest.current = null;
      setPractice(current.practice ?? blank);
      setGuess("");
      setRun(current);
    });
  }

  async function start(event?: React.FormEvent) {
    event?.preventDefault();
    if (!run) return;
    const path = `/tutorial/runs/${run.id}`;
    await perform(async () => {
      if (run.status === "draft") {
        try {
          await api(`${path}/practice`, { ...practiceOptions(storageKey), method: "PUT", body: JSON.stringify(practice) });
        } catch (cause) {
          if (!(cause instanceof ApiError && cause.status === 409)) throw cause;
          const current = await api<Run>(path, practiceOptions(storageKey));
          if (current.status !== "draft") {
            deductionRequest.current = null;
            setRun(current);
            return;
          }
          throw cause;
        }
      }
      deductionRequest.current ??= challengeRequestId();
      const current = await api<Run>(`${path}/deduction`, {
        ...practiceOptions(storageKey), method: "POST", body: JSON.stringify({ request_id: deductionRequest.current }),
      });
      deductionRequest.current = null;
      setRun(current);
    });
  }

  async function inquire(event: React.FormEvent) {
    event.preventDefault();
    if (!run) return;
    await perform(async () => {
      const result = await api<Run>(`/tutorial/runs/${run.id}/inquiry`, {
        ...practiceOptions(storageKey), method: "POST", body: JSON.stringify({ text: guess }),
      });
      setRun(result);
    });
  }

  const changeAbility = (patch: Partial<Practice["ability"]>) => {
    setPractice(value => ({ ...value, ability: { ...value.ability, ...patch } }));
  };

  return <PageShell title="蓑翁引路" subtitle={scene?.name} width="read" back={{ to: "/home", label: "返回首页" }}>
    {error && <p className="err" role="alert">{error}</p>}
    {!scene && (error ? <button className="btn btn-ghost" onClick={() => { setError(""); setReload(n => n + 1); }}>重试</button>
      : <p className="muted" role="status">正在翻阅山道一卷…</p>)}

    {scene && !run && <section className="level-section tutorial-opening">
      <GuideNote><p>老夫蓑翁。先写一门奇术，交给一位奇人，再随他上山道。</p></GuideNote>
      <p>{scene.background}</p>
      <p><strong>目标</strong>　{scene.victory_condition}</p>
      <p className="muted">每次练习独立，练习作品与推演两小时内失效。{!user && "未登录时每天可开启三次。"}</p>
      <button className="btn btn-primary" disabled={busy} onClick={() => void open()}>{busy ? "正在开启…" : "开启教程"}</button>
    </section>}

    {scene && run?.status === "draft" && <form className="tutorial-workshop level-section" onSubmit={start}>
      <GuideNote><p>写清奇术的效果，再给奇人装上。临阵打算怎么做，也可写在策略里。</p></GuideNote>
      <fieldset disabled={busy}>
        <legend>练习奇术</legend>
        <label className="field">名称<input className="input" maxLength={10} required value={practice.ability.name}
          onChange={e => changeAbility({ name: e.target.value })} /></label>
        <label className="field">效果<input className="input" maxLength={50} required value={practice.ability.effect}
          onChange={e => changeAbility({ effect: e.target.value })} /></label>
        <label className="field">条件与限制（可留空）<textarea className="textarea" rows={2} maxLength={500} value={practice.ability.detail}
          onChange={e => changeAbility({ detail: e.target.value })} /></label>
        <button type="button" className="btn btn-ghost" disabled={Boolean(practice.ability.name || practice.ability.effect || practice.ability.detail)}
          onClick={() => changeAbility({ name: "定身一息", effect: "令眼前一人暂时无法移动，持续一息。" })}>填入示例奇术</button>
      </fieldset>
      <fieldset disabled={busy}>
        <legend>练习奇人</legend>
        <label className="field">名号<input className="input" maxLength={30} required value={practice.character_name}
          onChange={e => setPractice({ ...practice, character_name: e.target.value })} /></label>
        <label className="field">简介（可留空）<textarea className="textarea" rows={2} maxLength={500} value={practice.character_bio}
          onChange={e => setPractice({ ...practice, character_bio: e.target.value })} /></label>
        <label className="tutorial-equip">
          <input type="checkbox" required checked={practice.equipped} onChange={e => setPractice({ ...practice, equipped: e.target.checked })} />
          装配{practice.ability.name ? `「${practice.ability.name}」` : "这门奇术"}
        </label>
      </fieldset>
      <section>
        <h2>上山道</h2>
        <p>{scene.background}</p>
        <p><strong>目标</strong>　{scene.victory_condition}</p>
        {scene.rules.map(rule => <p key={rule} className="muted">{rule}</p>)}
        <label className="field">策略（可留空）<textarea className="textarea" rows={3} maxLength={1000} value={practice.strategy}
          onChange={e => setPractice({ ...practice, strategy: e.target.value })} /></label>
        <button className="btn btn-primary" disabled={busy}>{busy ? "正在起笔…" : "开始推演"}</button>
      </section>
    </form>}

    {run?.status === "running" && <section className="level-section tutorial-running" role="status">
      <h2>正在推演</h2><p>蓑翁正等着看这一局如何收场。请留在这里，行迹写成后会自动展开。</p>
    </section>}

    {run?.status === "failed" && <section className="level-section">
      <h2>推演中断</h2><p>{run.attempt < 2 ? "练习奇人与奇术已保留，可以再试一次。" : "重试仍未完成，本次练习已结束。"}</p>
      <button className="btn btn-primary" disabled={busy} onClick={() => void (run.attempt < 2 ? start() : open())}>
        {run.attempt < 2 ? "重试推演" : "开启新练习"}
      </button>
    </section>}

    {run && (run.status === "inquiry" || run.status === "complete") && <>
      <ScenarioManuscript messages={run.message ? [run.message] : []}
        own="challenger" ownLabel={run.practice?.character_name ?? "挑战者"} title={run.won ? "胜利条件已达成" : "胜利条件未达成"}
        emptyText="暂无正文" unlocked={run.status === "complete"} />
      {run.status === "inquiry" ? <form className="level-section tutorial-inquiry" onSubmit={inquire}>
        <GuideNote><p>胜负已经落定。按下面这句话道出猜测，便能看破悍匪的奇术，读到推演全文。</p></GuideNote>
        <blockquote>{run.guided_guess}</blockquote>
        <label className="field">道出猜测<input className="input" required maxLength={200} value={guess}
          onChange={e => setGuess(e.target.value)} /></label>
        <div className="level-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setGuess(run.guided_guess ?? "")}>照此填写</button>
          <button className="btn btn-primary" disabled={busy || guess.trim() !== run.guided_guess}>提交询问</button>
        </div>
      </form> : <section className="level-section">
        <GuideNote><p>这门奇术已看破，推演全文已解锁。下次遇敌，且从行迹里寻线索。</p></GuideNote>
        <div className="level-actions">
          <Link className="btn btn-primary" to={user ? "/yiwenlu" : "/register"}
            state={user ? undefined : { from: { pathname: "/yiwenlu" } }}>
            {user ? "前往异闻录" : "注册，写下正式作品"}
          </Link>
          <button className="btn btn-ghost" disabled={busy} onClick={() => void open()}>再开一份练习</button>
        </div>
      </section>}
    </>}
  </PageShell>;
}
