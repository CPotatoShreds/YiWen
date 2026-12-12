import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import PageShell from "../components/PageShell";
import { PaperDialog } from "../components/Guide";
import { SealStamp } from "../components/Ornaments";
import type { Character, ScenarioDraft } from "../types";

export type Level = { id: string; number: number; name: string; subtitle: string; introduction: string; status: string; available: boolean; passed: boolean };
type Card = { index: number; cracked: boolean; name?: string; effect?: string; missing?: string };
type Round = { id: string; text: string; comments: { index: number; items: { text: string; verdict: string }[] }[] };
export type Panel = { cracked_cards: Card[]; guess_rounds: Round[]; guess_credits: number; needs_refresh: boolean; job: { done: number; total: number } | null; error: string };
export type LevelDetailData = Level & {
  scenario: ScenarioDraft; roster: { character_name: string; character_bio: string };
  my_progress: Panel; my_challenges: { id: string; status: string; won: boolean | null; challenger_character_name: string }[];
};

export function Levels() {
  const [rows, setRows] = useState<Level[]>();
  const [error, setError] = useState("");
  useEffect(() => { api<Level[]>("/levels", { cache: "no-store" }).then(setRows).catch(e => setError(e.message)); }, []);
  return <PageShell title="关卡模式" width="read" subtitle="一关一境。选定奇人，试出你的破局之法。" back={{ to: "/home" }}>
    {error && <p className="err">{error}</p>}
    {!rows && !error && <p>正在翻阅…</p>}
    {rows?.length === 0 && <p className="muted">暂无开放关卡</p>}
    {rows?.map(row => {
      const content = <><span>第 {row.number} 关</span><div><strong>{row.name}</strong>
        <p>{row.subtitle || row.introduction}</p></div>
        <span>{row.passed ? "已通关" : row.available ? "可挑战" : "未解锁 · 请先通过上一关"}</span></>;
      return row.available ? <Link className="level-row" key={row.id} to={`/levels/${row.id}`}>{content}</Link>
        : <div key={row.id} className="level-row is-locked">{content}</div>;
    })}
  </PageShell>;
}

export function Inquiries({ id, panel, reload, prompt = false }: { id: string; panel: Panel; reload: () => Promise<unknown>; prompt?: boolean }) {
  const { user } = useAuth();
  const key = `${user?.id}/${id}`;
  const [open, setOpen] = useState(() => prompt && panel.needs_refresh && !panel.job &&
    !(JSON.parse(localStorage.getItem("quietLevels") || "[]") as string[]).includes(key));
  const [quiet, setQuiet] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const waiting = !!panel.job;
  const latest = useRef(reload);
  useEffect(() => { latest.current = reload; });
  useEffect(() => {
    if (!waiting) return;
    let cancelled = false;
    let timer: number;
    async function poll() {
      await latest.current();
      if (!cancelled) timer = window.setTimeout(poll, 1200);
    }
    timer = window.setTimeout(poll, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [waiting]);
  function close() {
    if (quiet) localStorage.setItem("quietLevels", JSON.stringify([...new Set([...JSON.parse(localStorage.getItem("quietLevels") || "[]"), key])]));
    setOpen(false);
  }
  async function send(kind: "refresh" | "guess" | "verify") {
    setBusy(true);
    setError("");
    try {
      await api(`/levels/${id}/inquiries`, { method: "POST", body: JSON.stringify({ kind, text: kind === "guess" ? text : "" }) });
      if (kind === "guess") setText("");
      if (kind === "refresh") close();
      reload();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const locked = busy || !!panel.job;
  const all = panel.cracked_cards.every(c => c.cracked);
  return <section className="level-section">
    <h2>看破奇术</h2>
    <p>每次推演结算得三次询问。道出猜测后可免费检定，全部看破即可阅读推演全文。</p>
    {panel.needs_refresh && <div className="level-actions"><span>对方奇术已变。新询问按当前奇术判断。</span>
      <button className="btn btn-ghost" disabled={locked} onClick={() => setOpen(true)}>刷新全部询问</button></div>}
    {panel.cracked_cards.map(c => <p key={c.index}><b>第 {c.index} 门　{c.cracked ? c.name : "尚未看破"}</b>　{c.cracked ? c.effect : c.missing}</p>)}
    {panel.guess_rounds.map((r, i) => <details key={r.id} open={i === panel.guess_rounds.length - 1}>
      <summary>第 {i + 1} 问　{r.text}</summary>
      {r.comments.map(group => <div key={group.index}>{group.items.map((a, j) =>
        <p key={j}>第 {group.index} 门 · {a.text}　<b>{a.verdict}</b></p>)}</div>)}
    </details>)}
    {!all && <textarea className="textarea" aria-label="道出猜测" placeholder="试着说出对方奇术的效果或条件" value={text} onChange={e => setText(e.target.value)} />}
    <div className="level-actions">
      <span>剩余 {panel.guess_credits} 次</span>
      {all ? <strong>已全部看破</strong> : <>
        <button className="btn btn-ghost" disabled={locked || !panel.guess_rounds.length} onClick={() => send("verify")}>检定看破</button>
        <button className="btn btn-primary" disabled={locked || !text.trim() || !panel.guess_credits} onClick={() => send("guess")}>道出猜测</button>
      </>}
    </div>
    {panel.job && <p role="status">正在询问，已完成 {panel.job.done} / {panel.job.total}</p>}
    {(error || panel.error) && <p className="err">{error || panel.error}</p>}
    {open && panel.needs_refresh && <PaperDialog label="刷新询问" close={close}>
      <h2>当前奇人发生了变化，是否刷新全部询问？</h2>
      <p>刷新将根据当前奇术重新回答此前的询问，并重新检定看破情况，不消耗询问次数。成功后将替换旧答案。</p>
      <label><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} /> 本次登录不再提示</label>
      {error && <p className="err">{error}</p>}
      <div className="level-actions"><button className="btn btn-ghost" onClick={close}>关闭</button>
        <button className="btn btn-primary" disabled={locked} onClick={() => send("refresh")}>刷新</button></div>
    </PaperDialog>}
  </section>;
}

export function LevelDetail() {
  const { id = "" } = useParams();
  const path = `/levels/${id}`;
  const [level, setLevel] = useState<LevelDetailData>();
  const [people, setPeople] = useState<Character[]>([]);
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState("");
  const load = () => api<LevelDetailData>(path, { cache: "no-store" }).then(setLevel).catch(e => setError(e.message));
  useEffect(() => {
    api<LevelDetailData>(path, { cache: "no-store" }).then(setLevel).catch(e => setError(e.message));
    api<Character[]>("/creator/characters", { cache: "no-store" }).then(rows => setPeople(rows.filter(c => c.ability_ids.length))).catch(e => setError(e.message));
  }, [path]);
  if (!level) return <p>{error || "正在翻阅…"}</p>;
  const s = level.scenario;
  const selected = chosen || people[0]?.id;
  const workshop = `/yiwenlu?level=${id}`;
  const pending = level.my_challenges.find(r => r.status === "resolving");
  return <PageShell width="read" title={s.name} eyebrow={`第 ${level.number} 关`} subtitle={s.subtitle || s.introduction}
    back={{ to: "/levels" }} actions={level.passed ? <SealStamp char="过" size={40} /> : undefined}>
    {error && <p className="err">{error}</p>}
    <article className="level-section">
      <p>{s.background}</p><h2>目标 · {s.victory_condition}</h2>
      <ol>{s.rules.map((r,i) => <li key={i}>{r}</li>)}</ol>
      {s.judgement_rules.map((r,i) => <p className="muted" key={i}>{r}</p>)}
      <h3>对手　{level.roster.character_name}</h3><p>{level.roster.character_bio}</p>
    </article>
    <section className="level-section">
      <h2>{level.passed ? "已通关 · 再试一局" : "选择出战奇人"}</h2>
      {people.length > 0 && <select aria-label="出战奇人" className="input" value={selected} onChange={e => setChosen(e.target.value)}>
        {people.map(c => <option key={c.id} value={c.id}>{c.name} · {c.ability_ids.length} 门奇术</option>)}
      </select>}
      <div className="level-actions">
        <Link className="btn btn-ghost" to={workshop}>去异闻录调整装配</Link>
        {(selected || pending) && <Link className="btn btn-primary" to={`/levels/${id}/battle?character=${selected || ""}${pending ? "&run=" + pending.id : ""}`}>
          {pending ? "继续对局" : "前往出战"}
        </Link>}
      </div>
    </section>
    <Inquiries id={id} panel={level.my_progress} reload={load} prompt />
    {!!level.my_challenges.length && <section className="level-section"><h2>往期推演</h2>
      {level.my_challenges.map((r,i) => <Link className="level-row" key={r.id} to={`/levels/${id}/battle?run=${r.id}`}>
        <span>第 {level.my_challenges.length-i} 局</span><b>{r.challenger_character_name}</b>
        <span>{r.won ? "达成" : r.won === false ? "未达成" : r.status === "failed" ? "未完成" : "推演中"}</span></Link>)}
    </section>}
  </PageShell>;
}
