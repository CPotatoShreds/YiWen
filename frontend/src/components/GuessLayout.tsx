import { createPortal } from "react-dom";
import { Fragment, useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";
import { formatShortDateTime } from "../datetime";
import { guessAtoms, verificationRows, type Panel, type InquiryKind } from "../guessModel";
import { scenarioQuery } from "../scenarioQueries";
import type { ScenarioHistoryItem } from "../scenarioModel";
import { useFloatingBall } from "../useFloatingBall";
import { PaperDialog } from "./Guide";
import GuessAnswers from "./GuessAnswers";
import { XIcon } from "./icons";
import "./GuessLayout.css";

type Opponent = {
  roster: { character_name: string };
  viewer_role?: string;
  my_progress?: Panel | null;
  my_challenges: ScenarioHistoryItem[];
};

export default function GuessLayout() {
  const { id, levelId, scenarioSlug, rosterId } = useParams();
  const level = id || levelId;
  const path = level ? `/levels/${level}` : `/scenarios/${scenarioSlug}/rosters/${rosterId}`;
  const query = useQuery({
    ...scenarioQuery<Opponent>(path),
    refetchOnMount: "always",
    refetchInterval: q => q.state.data?.my_progress?.job ? 1200 : false,
  });
  const data = query.data;
  return <>
    <Outlet />
    {data && (!data.viewer_role || data.viewer_role === "challenger") &&
      <GuessWindow key={path} path={path} level={level} data={data} reload={query.refetch} readError={query.error?.message} />}
  </>;
}

const action = { guess: "判定中", verify: "检定中", refresh: "刷新中" };

function GuessWindow({ path, level, data, reload, readError }: {
  path: string; level?: string; data: Opponent; reload: () => Promise<unknown>; readError?: string;
}) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const eligible = data.my_challenges.filter(c => !c.is_trial && (c.status === "won" || c.status === "lost"));
  const run = eligible.find(c => c.id === params.get("run")) ?? eligible[0];
  const panel = data.my_progress;
  const cards = panel?.cracked_cards ?? [];
  const credits = panel?.guess_credits ?? 0;
  const rounds = panel?.guess_rounds ?? [];
  const checks = verificationRows(cards);
  const all = !!cards.length && cards.every(c => c.cracked);
  const key = `${user?.id}/${level}`;
  const [confirm, setConfirm] = useState(() => !!level && pathname === path && panel?.needs_refresh && !panel.job &&
    !JSON.parse(localStorage.getItem("quietLevels") || "[]").includes(key));
  const [quiet, setQuiet] = useState(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState<InquiryKind>();
  const [error, setError] = useState("");
  const lock = useRef(false);
  const ball = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const floating = useFloatingBall();
  const busy = sending || panel?.job?.kind;
  const writable = !all && !!credits && (!!run || !!level);
  const canVerify = (level || run) && rounds.some(r => !r.status || r.status === "complete");
  const problem = error || readError || (!busy && panel?.error);

  useEffect(() => {
    if (!open) return;
    const target = !matchMedia("(max-width: 600px)").matches && input.current && !input.current.disabled ? input : title;
    target.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (open && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [open, rounds.length, checks.length, busy]);

  function close() {
    setOpen(false);
    ball.current?.focus({ preventScroll: true });
  }
  function dismiss() {
    if (quiet) localStorage.setItem("quietLevels", JSON.stringify([...new Set([...JSON.parse(localStorage.getItem("quietLevels") || "[]"), key])]));
    setConfirm(false);
  }
  async function send(kind: InquiryKind) {
    if (lock.current || busy || (!level && !run) || readError) return;
    lock.current = true;
    setSending(kind);
    setError("");
    const text = kind === "guess" ? draft.trim() : "";
    const url = level ? `${path}/inquiries` : `/scenario-challenges/${run.id}/guess${kind === "verify" ? "/verify" : ""}`;
    try {
      await api(url, { method: "POST", body: JSON.stringify(level ? { kind, text } : { text }) });
      if (kind === "guess") setDraft("");
      if (kind === "refresh") dismiss();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await reload();
      lock.current = false;
      setSending(undefined);
    }
  }

  return createPortal(<div className="guess-layer" style={floating.style}>
    <button ref={ball} className="guess-fab" aria-label="道出猜测" aria-expanded={open} aria-haspopup="dialog"
      data-dragging={floating.dragging} aria-busy={!!busy} {...floating.handlers} onClick={e => {
        floating.handlers.onClick(e);
        if (e.defaultPrevented) return;
        if (open) close();
        else { setOpen(true); void reload(); }
      }}>猜测</button>
    {open && <section role="dialog" aria-labelledby="guess-title" className="guess-window"
      onKeyDown={e => { if (e.key === "Escape" && !e.nativeEvent.isComposing && !confirm) { e.stopPropagation(); close(); } }}>
      <header>
        <h2 tabIndex={-1} ref={title} id="guess-title">{data.roster.character_name}</h2>
        <span>{all ? "已全部看破" : `余 ${credits} 次`}</span>
        <button aria-label="收起猜测" onClick={close}><XIcon /></button>
      </header>
      <div className="guess-log" ref={list} tabIndex={0} aria-label="猜测与检定记录">
        {!rounds.length && <p className="guess-empty">{all ? "已全部看破" : credits ? "尚未道出猜测" : "推演结算后可道出猜测"}</p>}
        {rounds.map((r, i) => <Fragment key={r.id || i}>
          <section>
            <h3>第 {i+1} 问 {r.status === "failed" && "· 未完成"}<time>{formatShortDateTime(r.created_at)}</time></h3>
            {guessAtoms(r, cards).map(atom => <div key={atom.index}>
              <p>{atom.text}</p><GuessAnswers answers={atom.answers} />
            </div>)}
          </section>
          {checks.filter(check => check.afterRound === i+1).map(check => <section key={check.id}>
            <h3>检定看破<time>{formatShortDateTime(check.createdAt)}</time></h3>
            <GuessAnswers answers={check.answers} />
          </section>)}
        </Fragment>)}
      </div>
      <footer>
        {busy && <p role="status">{action[busy]} {panel?.job?.total && panel.job.total > 1 ? `${panel.job.done} / ${panel.job.total}` : ""}</p>}
        {problem && <p role="alert">{problem} {readError && <button onClick={() => void reload()}>重试</button>}</p>}
        {panel?.needs_refresh && <button disabled={!!busy} onClick={() => setConfirm(true)}>奇术已变 · 刷新全部询问</button>}
        {!all && <>
          {writable && <textarea ref={input} aria-label="猜测内容" rows={2} value={draft} maxLength={1000}
            placeholder="写下你的猜测" readOnly={!!sending} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && draft.trim()) {
                e.preventDefault(); void send("guess");
              }
            }} />}
          <div className="guess-actions">
            <button disabled={!!busy || !!readError || !canVerify} onClick={() => void send("verify")}>检定看破</button>
            <button disabled={!!busy || !!readError || !writable || !draft.trim()} onClick={() => void send("guess")}>道出猜测</button>
          </div>
        </>}
      </footer>
    </section>}
    {confirm && panel?.needs_refresh && <PaperDialog label="刷新询问" close={dismiss}>
      <h2>刷新全部询问？</h2>
      <p>按当前奇术重新回答并检定，成功后替换旧答案，不消耗次数。</p>
      <label><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} /> 本次登录不再提示</label>
      {problem && <p className="err">{problem}</p>}
      <div className="level-actions"><button className="btn btn-ghost" onClick={dismiss}>取消</button>
        <button className="btn btn-primary" disabled={!!busy || !!readError} onClick={() => void send("refresh")}>刷新</button></div>
    </PaperDialog>}
  </div>, document.body);
}
