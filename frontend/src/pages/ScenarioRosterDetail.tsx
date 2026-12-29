import { useGuide } from "../guide/context";
import { Component, useEffect, createRef, useRef, useState, type CSSProperties, type ReactNode } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useFighters } from "../useFighters";
import { FighterList, StrategyField } from "../components/ChallengeFields";
import { scenarioQuery } from "../scenarioQueries";
import { challengeRequestId, startScenarioChallenge } from "../scenarioChallenge";
import { isInProgress, type ScenarioHistoryItem } from "../scenarioModel";
import { cardClues, type GuessCard, type Panel } from "../guessModel";
import { formatShortDateTime } from "../datetime";
import { SealStamp } from "../components/Ornaments";
import { BackButton } from "../components/PageShell";
import { ChevronLeftIcon, ChevronRightIcon } from "../components/icons";
import type { ScenarioDraft } from "../types";
import { SceneRules } from "../components/SceneRules";
import "./Yiwenlu.css";
import "./ChallengeDeck.css";

export type ChallengeContext = {
  scenario: ScenarioDraft & { slug: string };
  roster: {
    character_name: string;
    character_bio: string;
    owner_name?: string;
    ability_count: number;
    challenger_win_rate: number | null;
  };
  viewer_role?: "challenger" | "owner" | "both";
  my_progress?: Panel | null;
  my_challenges: ScenarioHistoryItem[];
};

type Selection = { cards: GuessCard[]; selected: number; pick: (i: number) => void };
type JournalTab = "clues" | "records";

const digits = ["一", "二", "三", "四"];
const ordinal = (i: number) => `第${digits[i]}门`;

function OpponentCard({ level, roster, cards, selected, pick, go, active }: Selection & {
  level: boolean; roster: ChallengeContext["roster"]; go: (next: number) => void; active: boolean;
}) {
  const rate = roster.challenger_win_rate;
  return <>
    <div className="codex__head">
      <div className="codex__identity"><h2 title={roster.character_name}>{roster.character_name}</h2></div>
      <SealStamp className="codex__seal" char={Array.from(roster.character_name)[0]} />
      {!level && <span className="byline" title={roster.owner_name}>{roster.owner_name} 刻印</span>}
    </div>
    <div className="codex__view">
      <p className="codex__bio scroll" tabIndex={0}>{roster.character_bio || "暂无"}</p>
      <div className="codex__section">
        <div className="codex__section-head">
          <h3>装配奇术</h3>
          <span className="codex__count">{cards.length}/4</span>
        </div>
        <div className="codex__slots" role="group" aria-label="装配奇术">
          {cards.map((card, i) => <button key={card.index} className="codex__slot" aria-pressed={i === selected}
            data-cracked={card.cracked} title={card.cracked ? card.name : undefined}
            onClick={() => pick(i)}>
            <span className="codex__slot-body">
              <b>{card.cracked ? card.name : ordinal(i)}</b>
              {card.cracked && <small>{card.effect}</small>}
            </span>
            {!card.cracked && <span className="veiled">未看破</span>}
            <ChevronRightIcon size={14} />
          </button>)}
        </div>
        {!level && <div className="win-rate">
          <span>挑战者胜率</span>
          <b>{rate == null ? "暂无" : Math.round(rate * 100) + "%"}</b>
        </div>}
      </div>
    </div>
    <footer className="page-actions">
      <button className="btn btn-ghost" inert={!active} onClick={() => go(0)}><ChevronLeftIcon size={16} />回看场景</button>
      <button className="btn btn-primary" inert={active} onClick={() => go(1)}>查看线索<ChevronRightIcon size={16} /></button>
    </footer>
  </>;
}

function Journal({ data, cards, selected, pick, path, go, writing, pending, tab, setTab, reuse }: Selection & {
  data: ChallengeContext; path: string; go: (next: number) => void; writing: boolean; pending?: string;
  tab: JournalTab; setTab: (tab: JournalTab) => void; reuse: (run: ScenarioHistoryItem) => void;
}) {
  const runs = data.my_challenges;
  const card = cards[selected];
  const clues = card ? cardClues(data.my_progress?.guess_rounds ?? [], card)
    .filter((c) => c.verdict !== "已看破" && c.verdict !== "无结果").reverse() : [];
  return <>
    <div className="journal-head">
      <h2>线索与记录</h2>
      <span>已看破 {cards.filter((c) => c.cracked).length} / {cards.length}</span>
    </div>
    {writing && tab === "clues" && cards.length > 1 && <div className="edge-slots" role="group" aria-label="切换奇术">
      {cards.map((item, i) => <button key={item.index} className="edge-slot" aria-pressed={i === selected}
        data-cracked={item.cracked}
        aria-label={item.cracked ? `${ordinal(i)}：${item.name}（已看破）` : `${ordinal(i)}：未看破`}
        title={item.cracked ? item.name : ordinal(i)} onClick={() => pick(i)} />)}
    </div>}
    <Tabs.Root className="deck-tabs" value={tab} onValueChange={(value) => setTab(value as JournalTab)}>
      <Tabs.List className="brush-tabs" aria-label="线索与记录">
        <Tabs.Trigger value="clues">线索</Tabs.Trigger>
        <Tabs.Trigger value="records">记录</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="clues" className="journal-content clues scroll">
        <div key={selected} className="enter">
          {card?.cracked && <h3>{card.name}</h3>}
          {card?.cracked && <p className="effect">{card.effect}</p>}
          {!card?.cracked && card?.missing && <p className="effect">{card.missing}</p>}
          {clues.map((c, i) => <div className="clue" key={i}>
            <span>{c.text}</span>
            <b className={c.verdict === "是" ? "yes" : c.verdict === "否" ? "no" : ""}>{c.verdict}</b>
          </div>)}
          {!clues.length && !card?.missing && <p className="clue-empty">暂无</p>}
        </div>
      </Tabs.Content>
      <Tabs.Content value="records" className="journal-content records scroll enter">
        {runs.map((run) => {
          const live = isInProgress(run.status);
          return <div className="record-row" key={run.id}>
            <Link className="ink-slat" to={`${path}/${live ? "battle" : "records"}?run=${run.id}`}>
              <span className={run.won ? "yes" : run.won === false ? "no" : ""}>
                {live ? "推演中" : run.status === "failed" ? "未成卷" : run.won ? "胜" : "负"}
              </span>
              <span className="record-body"><span className="record-meta"><b>{run.challenger_character_name}</b>
                <time>{formatShortDateTime(run.created_at)}</time></span>
                <span className="record-strategy">{run.strategy || "未填写策略"}</span></span>
              <ChevronRightIcon size={14} />
            </Link>
            <button className="record-reuse" disabled={!!pending || !run.challenger_character_id}
              onClick={() => reuse(run)} title={pending ? "请先完成当前对局" : !run.challenger_character_id ? "原奇人已不存在" : "将本局奇人与策略填入起笔页"}>复用</button>
          </div>;
        })}
        {!runs.length && <p className="clue-empty">暂无</p>}
      </Tabs.Content>
    </Tabs.Root>
    <footer className="page-actions">
      <button className="btn btn-ghost" inert={!writing} onClick={() => go(1)}><ChevronLeftIcon size={16} />返回</button>
      <button className="btn btn-primary" inert={writing} onClick={() => go(2)}>{pending ? "继续对局" : "起笔"}<ChevronRightIcon size={16} /></button>
    </footer>
  </>;
}

function Draft({ path, active, pending, chosen, choose, strategy, setStrategy, inspect }: {
  path: string; active: boolean; pending?: string; chosen: string; choose: (id: string) => void;
  strategy: string; setStrategy: (text: string) => void; inspect: (id: string, actorId: string) => void;
}) {
  const { levelId, scenarioSlug, rosterId } = useParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [error, setError] = useState<string>(state?.error ?? "");
  const [busy, setBusy] = useState(false);
  const guide = useGuide();
  const submission = useRef<{ actor: string; text: string; id: string } | null>(null);
  const fighters = useFighters(active);
  const actor = chosen ? fighters.available.find(c => c.id === chosen) : fighters.available[0];
  const unavailable = !!chosen && !!fighters.characters.data && !actor;

  async function begin() {
    if (busy) return;
    if (pending) return navigate(`${path}/battle?run=${pending}`);
    if (!actor) return;
    const text = strategy.trim();
    const previous = submission.current;
    const id = previous?.actor === actor.id && previous.text === text ? previous.id : challengeRequestId();
    submission.current = { actor: actor.id, text, id };
    setError("");
    setBusy(true);
    try {
      const run = levelId ? (await api<{ id: string }>(`${path}/challenges`, {
        method: "POST", body: JSON.stringify({ character_id: actor.id, strategy: text, request_id: id }),
      })).id : await startScenarioChallenge(rosterId!, actor.id, text, id);
      if (guide.step === "launch") guide.go("battle", path + "/battle?run=" + run);
      else if (levelId) navigate(`/levels/${levelId}/battle?run=${run}`);
      else navigate(`/scenarios/${scenarioSlug}/rosters/${rosterId}/battle?run=${run}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "推演启动失败");
      setBusy(false);
    }
  }

  return <>
    <div className="journal-head">
      <h2>出战奇人</h2>
    </div>
    <FighterList fighters={fighters} selected={actor?.id} choose={choose} busy={busy}
      inspect={(id) => inspect(id, actor?.id ?? chosen)} />
    {unavailable && <p className="err" role="alert">原奇人已不可出战，请重新选择。</p>}
    <StrategyField value={strategy} change={setStrategy} busy={busy} placeholder="写下临阵策略" />
    {error && <p className="err scroll" role="alert">{error}</p>}
    <footer><button className="btn btn-primary" disabled={busy || (!actor && !pending)} onClick={begin}>
      {busy ? "起笔中…" : pending ? "继续对局" : "开始推演"}
    </button></footer>
  </>;
}

export default function ChallengeDeck() {
  const { levelId, scenarioSlug, rosterId } = useParams();
  const path = levelId ? `/levels/${levelId}` : `/scenarios/${scenarioSlug}/rosters/${rosterId}`;
  const { data, error } = useQuery(scenarioQuery<ChallengeContext>(path));
  if (!data) return error ? <p className="err">{error.message}</p> : <div className="roster-skeleton" />;
  return <Deck key={path} path={path} data={data} levelId={levelId} />;
}

const pairs = ["12", "23", "34"];
const titles = ["场景", "奇人", "线索与记录", "推演起笔"];

type TurnProps = { step: number; children: ReactNode };
type Leaf = { copy: HTMLElement; width: number; scroll: number[] } | null;

// 只保留换边那张纸的旧排版。翻动时两版共用左边缘，宽版逐渐收边，文字不缩放。
class TurningDeck extends Component<TurnProps> {
  deck = createRef<HTMLDivElement>();
  stop = () => {};

  getSnapshotBeforeUpdate({ step }: TurnProps): Leaf {
    const next = this.props.step;
    if (Math.abs(next - step) !== 1 || !matchMedia("(min-width:761px) and (prefers-reduced-motion:no-preference)").matches) return null;
    const sheet = this.deck.current!.children[Math.max(step, next)];
    const copy = sheet.cloneNode(true) as HTMLElement;
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");
    copy.classList.add("turn-copy");
    copy.querySelectorAll("[id]").forEach(node => node.removeAttribute("id"));
    return { copy, width: sheet.getBoundingClientRect().width,
      scroll: Array.from(sheet.querySelectorAll(".scroll"), node => node.scrollTop) };
  }

  componentWillUnmount() { this.stop(); }
  componentDidUpdate({ step: from }: TurnProps, _: unknown, old: Leaf) {
    const { step } = this.props;
    if (step === from) return;
    this.stop();
    const deck = this.deck.current!;
    const forward = step > from;
    const entering = deck.children[forward ? step + 1 : step] as HTMLElement;
    entering.focus({ preventScroll: true });
    if (!old) return;

    const leaving = deck.children[forward ? from : from + 1];
    const shared = deck.children[Math.max(step, from)] as HTMLElement;
    const left = deck.children[step].getBoundingClientRect();
    const right = deck.children[step + 1].getBoundingClientRect();
    const distance = right.left - left.left;
    const extra = right.width - left.width;
    const { copy } = old;
    Object.assign(copy.style, { left: shared.offsetLeft + "px", width: old.width + "px" });
    deck.append(copy);
    copy.querySelectorAll(".scroll").forEach((node, i) => node.scrollTop = old.scroll[i]);

    const timing = { duration: 480, easing: "cubic-bezier(.32,.04,.22,1)", fill: "both" } as const;
    const slide = (node: Element, x: number) => node.animate([{ transform: "translateX(" + x + "px)" }, { transform: "none" }], timing);
    const wide = forward ? copy : shared;
    const narrow = forward ? shared : copy;
    narrow.style.zIndex = "1";
    const edge = [{ clipPath: "inset(0)" }, { clipPath: "inset(0 " + extra + "px 0 0)" }];
    // 题字随纸走，容易换行的正文和页脚先淡出，避免新旧文字叠印。
    const text = wide.querySelectorAll(":scope > :not(.codex__head,.journal-head), .journal-head span, .byline");
    const fade = (node: Element, show: boolean) => node.animate(
      { opacity: show ? [0, 1] : [1, 0] }, { duration: show ? 175 : 120, delay: show ? 120 : 0, fill: "both" });
    const animations = [
      slide(leaving, forward ? distance : -distance - extra),
      slide(entering, forward ? distance + extra : -distance),
      slide(shared, forward ? distance : -distance),
      slide(copy, forward ? distance : -distance),
      wide.animate(forward ? edge : edge.reverse(), timing),
      ...Array.from(text, node => fade(node, !forward)),
      fade(narrow, forward),
    ];
    const finish = () => {
      this.stop = () => {};
      animations[0].onfinish = null;
      copy.remove();
      narrow.style.removeProperty("z-index");
      animations.forEach(a => a.cancel());
    };
    this.stop = finish;
    animations[0].onfinish = finish;
  }

  render() {
    const { step, children } = this.props;
    return <div className="codex__body deck" data-pair={pairs[step]} ref={this.deck}
      style={{ "--step": step } as CSSProperties}>{children}</div>;
  }
}

function Deck({ path, data, levelId }: {
  path: string; data: ChallengeContext; levelId?: string;
}) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const pair = params.get("pair");
  const step = pair && pairs.includes(pair) ? pairs.indexOf(pair) : levelId ? 0 : 1;
  const [index, pick] = useState<number>(state?.clueIndex ?? 0);
  const guide = useGuide();
  const [tab, setTab] = useState<JournalTab>(state?.journalTab ?? (guide.step === "cluesTab" ? "records" : "clues"));
  const [chosen, choose] = useState<string>(state?.characterId ?? "");
  const [strategy, setStrategy] = useState<string>(() => state?.strategy ?? guide.draft("strategy"));
  useEffect(() => {
    if (guide.step === "strategy") guide.save("strategy", strategy);
    if (guide.step === "launch" && data.my_challenges.length) {
      guide.go("battle", path + "/battle?run=" + data.my_challenges[0].id);
    }
  }, [guide, strategy, data.my_challenges, path]);
  const known = new Map(data.my_progress?.cracked_cards.map((c) => [c.index, c]));
  const cards = Array.from({ length: data.roster.ability_count }, (_, i) =>
    known.get(i + 1) ?? { index: i + 1, cracked: false });
  const selection = { cards, selected: cards[index] ? index : 0, pick };
  const pending = data.my_challenges.find((r) => isInProgress(r.status))?.id;

  function go(next: number) {
    if (next === 2 && pending) return navigate(`${path}/battle?run=${pending}`);
    setParams({ pair: pairs[next] }, { preventScrollReset: true });
  }

  function reuse(run: ScenarioHistoryItem) {
    if (pending || !run.challenger_character_id) return;
    choose(run.challenger_character_id);
    setStrategy(run.strategy ?? "");
    go(2);
  }

  function inspect(id: string, actorId: string) {
    if (levelId && guide.step === "inspectFighter") {
      guide.go("fighterInfo", "/yiwenlu/characters/" + id + "?" + new URLSearchParams({ level: levelId }));
      return;
    }
    navigate(`/yiwenlu/characters/${id}`, { state: {
      from: { pathname: path, search: "?pair=34" },
      draft: { characterId: actorId, strategy, clueIndex: selection.selected, journalTab: tab },
    } });
  }

  const sheets = [
    <SceneRules key="scene" scene={data.scenario}>
      <div className="codex__head">
        <h1>{data.scenario.name}</h1>
        <SealStamp char={Array.from(data.scenario.name).at(-1)!} className="codex__seal" />
      </div>
      <div className="passage scroll" tabIndex={0} aria-label="背景">{data.scenario.background}</div>
    </SceneRules>,
    <OpponentCard key="opponent" roster={data.roster} level={!!levelId} {...selection} pick={(i) => { pick(i); setTab("clues"); }} active={step !== 0} go={go} />,
    <Journal key="journal" data={data} {...selection} path={path} pending={pending} go={go} writing={step === 2} tab={tab} setTab={value => {
      setTab(value);
      if (guide.step === "recordsTab" && value === "records") guide.go("cluesTab");
      if (guide.step === "cluesTab" && value === "clues") guide.go("prepare");
    }} reuse={reuse} />,
    <Draft key="draft" path={path} active={step === 2} pending={pending} chosen={chosen} choose={choose}
      strategy={strategy} setStrategy={setStrategy} inspect={inspect} />,
  ];
  return <div className={"folio " + (levelId ? "cloud" : "river") + (data.scenario.background.length > 120 ? " extended" : "")}>
    <BackButton to={levelId ? "/levels" : `/scenarios/${data.scenario.slug}`} label={levelId ? "返回入世集" : "返回卷"} />
    <div className="deck-mask">
      <TurningDeck step={step}>
        {sheets.map((content, i) => <article key={i} tabIndex={-1} aria-label={titles[i]}
          data-side={i <= step ? "left" : "right"}
          className={"codex__sheet " + ["scene", "opponent", "journal", "draft"][i]}
          inert={i < step || i > step + 1}>{content}</article>)}
      </TurningDeck>
    </div>
  </div>;
}
