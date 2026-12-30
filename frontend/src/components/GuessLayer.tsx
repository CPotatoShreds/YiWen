import { useGuide } from "../guide/context";
import { BoatImage } from "./InkLandscape";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { matchPath, useLocation, useSearchParams } from "react-router-dom";
import { api, request } from "../api";
import { useAuth } from "../auth";
import { formatShortDateTime } from "../datetime";
import { guessAtoms, verificationRows, type GuessCard, type GuessRound, type GuessState, type InquiryKind, type LocalVerification, type Panel } from "../guessModel";
import type { ScenarioHistoryItem } from "../scenarioModel";
import { scenarioQuery } from "../scenarioQueries";
import { useFloatingBall } from "../useFloatingBall";
import { useInkFailure } from "../useInkFailure";
import { PaperDialog } from "./Guide";
import GuessAnswers from "./GuessAnswers";
import { XIcon } from "./icons";
import "./GuessLayout.css";

type Opponent = {
  roster: { character_name: string; ability_count?: number };
  viewer_role?: "challenger" | "owner" | "both";
  my_progress?: Panel | null;
  my_challenges: ScenarioHistoryItem[];
};

const ACTION_TEXT: Record<InquiryKind, string> = { guess: "判定中", verify: "检定中", refresh: "刷新中" };

function quietLevels(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem("quietLevels") || "[]");
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** 位于路由页面之外，同一刻印/篇目链路上共享悬浮球位置、窗口、轮次展示与草稿。 */
export default function GuessLayer() {
  const { pathname } = useLocation();
  const rosterMatch = matchPath({ path: "/scenarios/:scenarioSlug/rosters/:rosterId", end: false }, pathname);
  const levelMatch = matchPath({ path: "/levels/:levelId", end: false }, pathname);
  const rosterId = rosterMatch?.params.rosterId;
  const levelId = levelMatch?.params.levelId;
  const isRoster = Boolean(rosterMatch && rosterId && rosterId !== "new");
  const isLevel = Boolean(levelMatch && levelId);
  const path = isLevel ? `/levels/${levelId}` : isRoster ? `/scenarios/${rosterMatch?.params.scenarioSlug}/rosters/${rosterId}` : null;
  const context = useQuery({
    ...scenarioQuery<Opponent>(path ?? ""),
    enabled: !!path,
    refetchOnMount: "always",
    refetchInterval: (query) => query.state.data?.my_progress?.job ? 1200 : false,
  });
  if (!path || !context.data) return null;
  if (context.data.viewer_role === "owner") return null;
  return <GuessWindow key={path} path={path} level={isLevel ? levelId : undefined} data={context.data}
    reload={context.refetch} readError={context.error?.message} />;
}

function GuessWindow({ path, level, data, reload, readError }: {
  path: string;
  level?: string;
  data: Opponent;
  reload: () => Promise<unknown>;
  readError?: string;
}) {
  const client = useQueryClient();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const panel = data.my_progress;
  const history = data.my_challenges;
  const eligible = history.filter((item) => !item.is_trial && (item.status === "won" || item.status === "lost"));
  const run = eligible.find((item) => item.id === params.get("run")) ?? eligible[0];
  const challengeId = level ? undefined : run?.id ?? history.find((item) => !item.is_trial && item.status !== "failed")?.id;

  const contextRounds = panel?.guess_rounds ?? [];
  const statePath = `/scenario-challenges/${challengeId}`;
  const state = useQuery<GuessState>({
    queryKey: ["api", statePath],
    queryFn: ({ signal }) => request<GuessState>(statePath, { signal }),
    enabled: Boolean(challengeId && !level),
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const current = query.state.data;
      return current?.guess_in_flight || current?.verify_in_flight ? 1500 : false;
    },
  });
  const stateData = level ? undefined : state.data;
  // 判定/检定状态变化后同步回读刻印/篇目上下文，让页面卡片与线索随之更新
  useEffect(() => {
    if (state.data) void client.invalidateQueries({ queryKey: ["api", path], exact: true });
  }, [state.data, client, path]);
  const baseCards = stateData?.guess_cards ?? panel?.cracked_cards ?? [];
  const abilityCount = Math.max(data.roster.ability_count ?? 0, ...baseCards.map((card) => card.index));
  const cards: GuessCard[] = Array.from({ length: abilityCount }, (_, index) =>
    baseCards.find((card) => card.index === index + 1) ?? { index: index + 1, cracked: false });
  const rounds = stateData?.guess_rounds ?? contextRounds;
  const credits = stateData?.guess_credits ?? panel?.guess_credits ?? 0;
  const allCracked = cards.length > 0 && cards.every((card) => card.cracked);
  const key = `${user?.id}/${level ?? path}`;

  const [confirm, setConfirm] = useState(() => Boolean(level) && pathname === path && panel?.needs_refresh &&
    !panel?.job && !quietLevels().includes(key));
  const [quiet, setQuiet] = useState(false);
  const [open, setOpen] = useState(false);
  const guide = useGuide();
  const [draft, setDraft] = useState<string>(() => guide.draft("guess"));
  const [selectedRound, setSelectedRound] = useState<string>();
  const [submittedText, setSubmittedText] = useState("");
  const [verification, setVerification] = useState<Omit<LocalVerification, "complete">>();
  const [sending, setSending] = useState<InquiryKind>();
  const [error, setError] = useState("");
  const composing = useRef(false);
  const lock = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const floating = useFloatingBall();
  const hintId = useId();

  const pending = Boolean(stateData?.guess_in_flight || stateData?.verify_in_flight || (level && panel?.job));
  const busy = Boolean(sending || pending);
  const writable = !allCracked && credits > 0 && Boolean(run || level);
  const canVerify = Boolean(run || level) && rounds.some((round) => !round.status || round.status === "complete");
  useEffect(() => {
    if (["guess", "submitGuess", "feedback"].includes(guide.step)) {
      setOpen(true);
      if (guide.step === "guess") guide.save("guess", draft);
      if (canVerify && guide.step !== "feedback") guide.go("feedback");
      else if (guide.step === "submitGuess" && !busy && !draft && !canVerify) guide.go("guess");
    }
    if (guide.step === "verify") setOpen(false);
  }, [guide, draft, canVerify, busy]);
  const inkFailure = useInkFailure(!busy && (panel?.failure_reason === "insufficient_points"
    || (verification ? stateData?.verify_failure_reason === "insufficient_points"
      : rounds.at(-1)?.failure_reason === "insufficient_points")));
  const problem = error || readError || inkFailure || (!busy && panel?.error);
  const unavailable = level
    ? allCracked ? "已全部看破" : ""
    : !run ? "尚无可用对局" : allCracked ? "已全部看破" : credits <= 0 ? "当前没有可用的提问次数" : "";

  // 刚提交、后端尚未回传的轮次：用提交原文兜底，避免结果区一闪而空
  const justSubmitted: GuessRound | null = selectedRound && !rounds.some((item) => item.id === selectedRound)
    ? { id: selectedRound, text: submittedText, status: "matching" }
    : null;
  const knownRounds = justSubmitted ? [...rounds, justSubmitted] : rounds;
  const verifications = verificationRows(cards, verification ? { ...verification, complete: !busy && !state.isError } : undefined, pending);
  type Entry = { kind: "guess"; key: string; round: GuessRound; latest: boolean } | { kind: "verify"; key: string; result: typeof verifications[number] };
  const timeline: Entry[] = [];
  knownRounds.forEach((round, index) => {
    timeline.push({ kind: "guess", key: `guess:${round.id ?? index}`, round, latest: index === knownRounds.length - 1 });
    verifications.filter((item) => item.afterRound === index + 1).forEach((result) => timeline.push({ kind: "verify", key: result.id, result }));
  });
  verifications.filter((item) => item.afterRound <= 0 || item.afterRound > knownRounds.length)
    .forEach((result) => timeline.push({ kind: "verify", key: result.id, result }));

  const latestStatus = rounds[rounds.length - 1]?.status;
  const status = sending ? ACTION_TEXT[sending]
    : level && panel?.job ? `${ACTION_TEXT[panel.job.kind]}${panel.job.total && panel.job.total > 1 ? ` ${panel.job.done ?? 0} / ${panel.job.total}` : ""}`
      : stateData?.verify_in_flight ? "检定中"
        : pending || stateData?.guess_in_flight ? "判定中"
          : latestStatus === "failed" ? "本次猜测失败" : "";

  useEffect(() => {
    if (!open) return;
    const target = !window.matchMedia("(max-width: 600px)").matches && input.current && !input.current.disabled ? input.current : title.current;
    target?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (open && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [open, rounds.length, verifications.length, busy]);

  function dismissConfirm() {
    if (quiet) {
      try {
        localStorage.setItem("quietLevels", JSON.stringify([...new Set([...quietLevels(), key])]));
      } catch { /* 存储不可用时忽略 */ }
    }
    setConfirm(false);
  }

  async function reloadState() {
    const jobs: Promise<unknown>[] = [reload()];
    if (challengeId && !level) jobs.push(state.refetch());
    await Promise.allSettled(jobs);
  }

  async function send(kind: InquiryKind) {
    if (lock.current || busy || readError) return;
    if (!level && !run) return;
    if (kind === "guess" && (!writable || !draft.trim())) return;
    if (kind === "verify" && !canVerify) return;
    lock.current = true;
    setSending(kind);
    setError("");
    const text = kind === "guess" ? draft.trim() : "";
    try {
      if (level) {
        await api<{ status?: string }>(`${path}/inquiries`, { method: "POST", body: JSON.stringify({ kind, text }) });
      } else if (kind === "guess") {
        const result = await api<{ round_id?: string }>(`/scenario-challenges/${run!.id}/guess`, {
          method: "POST", body: JSON.stringify({ text }),
        });
        if (result.round_id) {
          setVerification(undefined);
          setSelectedRound(result.round_id);
          setSubmittedText(text);
        }
      } else {
        const result = await api<{ verification_id?: string }>(`/scenario-challenges/${run!.id}/guess/verify`, { method: "POST" });
        setVerification({ id: result.verification_id ?? `local:${Date.now()}`, afterRound: rounds.length, legacy: !result.verification_id });
      }
      if (kind === "guess") setDraft("");
      if (kind === "refresh") dismissConfirm();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "发送失败，请稍后再试");
    } finally {
      await reloadState();
      lock.current = false;
      setSending(undefined);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send("guess");
  }

  return <>
    <Dialog.Root open={open} onOpenChange={value => { if (value || !guide.active) setOpen(value); }} modal={false}>
      <Dialog.Trigger className="guess-fab" style={floating.style} {...floating.handlers}
        data-dragging={floating.dragging} data-covered={floating.covered}
        aria-label="道出猜测" aria-describedby={hintId} aria-busy={busy}>
        <BoatImage />
      </Dialog.Trigger>
      <span id={hintId} className="sr-only">可拖动；方向键调整位置，按 Enter 展开。</span>
      <Dialog.Portal>
        <Dialog.Content className="guess-window" style={floating.style} aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const target = window.matchMedia("(max-width: 600px)").matches || input.current?.disabled ? title.current : input.current;
            target?.focus({ preventScroll: true });
          }}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => { if (composing.current) event.preventDefault(); }}>
          <Dialog.Title className="sr-only">道出猜测</Dialog.Title>
          <header>
            <h2 ref={title} tabIndex={-1} id="guess-title">{data.roster.character_name}</h2>
            <span>{allCracked ? "已全部看破" : `余 ${credits} 次`}</span>
            <Dialog.Close aria-label="收起猜词"><XIcon size={18} /></Dialog.Close>
          </header>
          <div className="guess-log" ref={list} tabIndex={0} aria-label="猜测与检定记录">
            {!timeline.length && <p className="guess-empty">{allCracked ? "已全部看破" : credits ? "尚未道出猜测" : "推演结算后可道出猜测"}</p>}
            {timeline.map((entry) => entry.kind === "guess" ? (
              <section key={entry.key} aria-label={entry.latest ? "本次猜词结果" : "往次猜词结果"}>
                <h3>
                  {entry.latest ? "本次猜测" : "往次猜测"}
                  {entry.round.status === "failed" && " · 未完成"}
                  <time>{formatShortDateTime(entry.round.created_at)}</time>
                </h3>
                {guessAtoms(entry.round, cards).map((atom) => (
                  <div className="guess-atom" key={atom.index}>
                    <p>{atom.text}</p>
                    <GuessAnswers answers={atom.answers} />
                  </div>
                ))}
              </section>
            ) : (
              <section key={entry.key} aria-label="看破检定结果">
                <h3>检定看破<time>{formatShortDateTime(entry.result.createdAt)}</time></h3>
                <GuessAnswers answers={entry.result.answers} />
              </section>
            ))}
          </div>
          <footer>
            {busy && status && <p role="status">{status}</p>}
            {status && !busy && <p role="status">{status}</p>}
            {problem && <p role="alert">{problem}</p>}
            {!busy && problem && readError && <button type="button" onClick={() => void reloadState()}>重试</button>}
            {!level && state.isError && <p role="alert" className="err">{state.error.message}</p>}
            {panel?.needs_refresh && !confirm && (
              <button type="button" disabled={busy} onClick={() => setConfirm(true)}>奇术已变 · 刷新全部询问</button>
            )}
            {!allCracked && (
              <form onSubmit={submit} noValidate>
                {writable && (
                  <textarea ref={input} aria-label="猜测内容" rows={2} value={draft} maxLength={1000}
                    placeholder="写下你的猜测" disabled={busy || Boolean(unavailable)} readOnly={Boolean(sending)}
                    onCompositionStart={() => { composing.current = true; }}
                    onCompositionEnd={() => { composing.current = false; }}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && draft.trim()) {
                        event.preventDefault();
                        void send("guess");
                      }
                    }} />
                )}
                {unavailable && <p className="muted">{unavailable}</p>}
                <div className="guess-actions">
                  <button className="btn btn-ghost" type="button" disabled={busy || Boolean(readError) || !canVerify}
                    onClick={() => void send("verify")}>检定看破</button>
                  <button type="submit" className="btn btn-primary guess-submit" disabled={busy || Boolean(readError) || !writable || !draft.trim()}>道出猜测</button>
                </div>
              </form>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    {confirm && panel?.needs_refresh && (
      <PaperDialog label="刷新询问" close={dismissConfirm}>
        <h2>刷新全部询问？</h2>
        <p>按当前奇术重新回答并检定，成功后替换旧答案，不消耗次数。</p>
        <label className="refresh-quiet">
          <input type="checkbox" checked={quiet} onChange={(event) => setQuiet(event.target.checked)} /> 本次登录不再提示
        </label>
        {problem && <p className="err" role="alert">{problem}</p>}
        <div className="level-actions">
          <button type="button" className="btn btn-ghost" onClick={dismissConfirm}>取消</button>
          <button type="button" className="btn btn-primary" disabled={busy || Boolean(readError)} onClick={() => void send("refresh")}>刷新</button>
        </div>
      </PaperDialog>
    )}
  </>;
}
