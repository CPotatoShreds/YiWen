import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { scenarioQuery } from "../scenarioQueries";
import { challengeRequestId, startScenarioChallenge } from "../scenarioChallenge";
import { isInProgress, type ScenarioHistoryItem } from "../scenarioModel";
import { cardClues, type GuessCard, type Panel } from "../guessModel";
import { formatShortDateTime } from "../datetime";
import { SealStamp } from "../components/Ornaments";
import { BackButton } from "../components/PageShell";
import { ChevronLeftIcon, ChevronRightIcon, CheckIcon } from "../components/icons";
import type { Character, ScenarioDraft } from "../types";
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
type TabsProps = {
  label: string; target: string; values: string[]; index: number; select: (i: number) => void;
};

const digits = ["一", "二", "三", "四"];
const ordinal = (i: number) => `第${digits[i]}门`;

function Tabs({ label, values, index, select, target }: TabsProps) {
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    const count = values.length;
    const shortcuts: Record<string, number> = {ArrowRight:(index+1)%count, ArrowLeft:(index+count-1)%count, Home:0, End:count-1};
    const next = shortcuts[e.key];
    if (next == null) return;
    e.preventDefault();
    select(next);
    e.currentTarget.querySelectorAll("button")[next].focus({ preventScroll: true });
  }
  return <div role="tablist" aria-label={label} className="brush-tabs" onKeyDown={keys}>
    {values.map((v,i) => <button key={i} role="tab" aria-selected={i === index}
      tabIndex={i===index ? 0 : -1} aria-controls={target} id={target+i} onClick={()=>select(i)}>{v}</button>)}
  </div>
}

function Scene({ scene }: { scene: ScenarioDraft }) {
  const [tab, setTab] = useState(0);
  return <>
    <div className="codex__head">
      <h1>{scene.name}</h1>
      <SealStamp char={Array.from(scene.name).at(-1)!} className="codex__seal" />
    </div>
    <div className="passage scroll" tabIndex={0} aria-label="背景">{scene.background}</div>
    <Tabs label="场景" target="scene-body" values={["规则","胜利条件"]} index={tab} select={setTab}/>
    <div className="judgement" role="tabpanel" id="scene-body" aria-labelledby={"scene-body"+tab}>
      <div className={tab === 0 ? "scroll enter" : "scroll"} inert={tab !== 0} tabIndex={0}>
        {scene.rules.map((line,i)=><p key={i}>{line}</p>)}
      </div>
      <div className={tab === 1 ? "scroll enter" : "scroll"} inert={tab !== 1} tabIndex={0}>
        <strong>{scene.victory_condition}</strong>
        {scene.judgement_rules.length>0 && <h3>补充判定</h3>}
        {scene.judgement_rules.map((line,i)=><p key={i}>{line}</p>)}
      </div>
    </div>
  </>
}

function OpponentCard({ level, roster, cards, selected, pick, go, active }: Selection & {
  level: boolean; roster: ChallengeContext["roster"]; go: (next: number) => void; active: boolean;
}) {
  const rate = roster.challenger_win_rate;
  return <>
    <div className="codex__head">
      <div className="codex__identity"><h2 title={roster.character_name}>{roster.character_name}</h2></div>
      <SealStamp className="codex__seal" char={Array.from(roster.character_name)[0]}/>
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
          {cards.map((card,i)=><button key={card.index} className="codex__slot" aria-pressed={i===selected}
            onClick={()=>pick(i)}>
            <span className="codex__slot-body">
              <b>{card.cracked?card.name:ordinal(i)}</b>
              {card.cracked && <small>{card.effect}</small>}
            </span>
            {!card.cracked && <span className="veiled">未看破</span>}
            <ChevronRightIcon size={14}/>
          </button>)}
        </div>
        {!level && <div className="win-rate">
          <span>挑战者胜率</span>
          <b>{rate == null ? "暂无" : Math.round(rate * 100) + "%"}</b>
        </div>}
      </div>
    </div>
    <footer className="page-actions">
      <button className="btn btn-ghost" inert={!active} onClick={()=>go(0)}><ChevronLeftIcon size={16}/>回看场景</button>
      <button className="btn btn-primary" inert={active} onClick={()=>go(1)}>查看线索<ChevronRightIcon size={16}/></button>
    </footer>
  </>
}

function Journal({ data, cards, selected, pick, path, go, writing, pending }: Selection & {
  data: ChallengeContext; path: string; go: (next: number) => void; writing: boolean; pending?: string;
}) {
  const runs = data.my_challenges;
  const card = cards[selected];
  const clues = card ? cardClues(data.my_progress?.guess_rounds ?? [], card)
    .filter(c => c.verdict !== "已看破" && c.verdict !== "无结果").reverse() : [];
  return <>
    <div className="journal-head">
      <h2>线索与记录</h2>
      <span>已看破 {cards.filter(c=>c.cracked).length} / {cards.length}</span>
    </div>
    <Tabs label="奇术线索" target="clues" values={cards.map((_,i)=>ordinal(i))} index={selected} select={pick}/>
    <div className="columns">
      <div key={selected} className="clues scroll enter" role="tabpanel" id="clues" aria-labelledby={"clues"+selected} tabIndex={0}>
        <h3>{card?.cracked ? card.name : "奇术线索"}</h3>
        {card?.cracked && <p className="effect">{card.effect}</p>}
        {!card?.cracked && card?.missing && <p className="effect">{card.missing}</p>}
        {clues.map((c,i)=><div className="clue" key={i}>
          <span>{c.text}</span>
          <b className={c.verdict==="是"?"yes":c.verdict==="否"?"no":""}>{c.verdict}</b>
        </div>)}
        {!clues.length && !card?.missing && <p className="empty">暂无线索</p>}
      </div>
      <section className="records scroll">
        <h3>往期记录</h3>
        {runs.map(run => {
          const live = isInProgress(run.status);
          return <Link key={run.id} to={`${path}/${live ? "battle" : "records"}?run=${run.id}`}>
            <span className={run.won ? "yes" : run.won === false ? "no" : ""}>
              {live ? "推演中" : run.status === "failed" ? "未成卷" : run.won ? "胜" : "负"}
            </span>
            <span><b>{run.challenger_character_name}</b>
              <time>{formatShortDateTime(run.created_at)}</time></span>
            <ChevronRightIcon size={14}/>
          </Link>;
        })}
        {!runs.length && <p className="empty">暂无记录</p>}
      </section>
    </div>
    <footer className="page-actions">
      <button className="btn btn-ghost" inert={!writing} onClick={()=>go(1)}><ChevronLeftIcon size={16}/>返回</button>
      <button className="btn btn-primary" inert={writing} onClick={()=>go(2)}>{pending ? "继续对局" : "起笔"}<ChevronRightIcon size={16}/></button>
    </footer>
  </>
}

function Draft({ path, active, pending }: {
  path: string; active: boolean; pending?: string;
}) {
  const { levelId, scenarioSlug, rosterId } = useParams();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { state } = useLocation();
  const [chosen, choose] = useState<string>(state?.characterId ?? "");
  const [strategy, setStrategy] = useState<string>(state?.strategy ?? "");
  const [error, setError] = useState<string>(state?.error ?? "");
  const [busy, setBusy] = useState(false);
  const submission = useRef<{ actor: string; text: string; id: string } | null>(null);
  const characters = useQuery({
    queryKey: ["creator", "characters", "battle"],
    queryFn: ({ signal }) => api<Character[]>("/creator/characters", { signal }),
    enabled: active,
    staleTime: 0,
  });
  const { data: abilities } = useQuery({
    queryKey: ["creator", "abilities", "battle"],
    queryFn: ({ signal }) => api<{ id: string; name: string }[]>("/creator/abilities", { signal }),
    enabled: active,
  });
  const available = (characters.data ?? []).filter(c => c.ability_ids.length >= 1 && c.ability_ids.length <= 4);
  const names = new Map(abilities?.map(a => [a.id, a.name]));
  const actor = available.find(c => c.id === chosen) ?? available[0];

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
      void cache.invalidateQueries({ queryKey: scenarioQuery(path).queryKey });
      if (levelId) navigate(`/levels/${levelId}/battle?run=${run}`);
      else navigate(`/scenarios/${scenarioSlug}/rosters/${rosterId}/battle?run=${run}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "推演启动失败");
      setBusy(false);
    }
  }

  return <>
    <div className="journal-head">
      <h2>出战奇人</h2>
      <Link to={levelId ? `/yiwenlu?level=${levelId}` : "/yiwenlu"}>异闻录 <ChevronRightIcon size={14}/></Link>
    </div>
    <div className="codex__list scroll" role="group" aria-label="出战奇人">
      {characters.isLoading && <p>正在翻阅…</p>}
      {characters.error && <p className="err">{characters.error.message}</p>}
      {characters.data && !available.length && <p>暂无装配奇术的奇人</p>}
      {available.map(a => {
        const arts = a.ability_ids.map(id => names.get(id)).filter(Boolean).join("　·　");
        return <button key={a.id} aria-pressed={actor === a} disabled={busy}
          className={"codex__item" + (actor === a ? " is-active" : "")}
          onClick={() => choose(a.id)} title={[a.bio, arts].filter(Boolean).join("\n")}>
          <SealStamp char={Array.from(a.name)[0]} className="codex__item-seal"/>
          <span className="codex__item-body">
            <b className="codex__item-name">{a.name}</b>
            <span className="codex__item-meta">{arts || `${a.ability_ids.length} 门奇术`}</span>
          </span>
          {actor === a && <CheckIcon size={16}/>}
        </button>;
      })}
    </div>
    <label className="write-field">
      <span>策略<small>{strategy.length} / 1000</small></span>
      <textarea id="battle-strategy" value={strategy} disabled={busy} maxLength={1000}
        onChange={e => setStrategy(e.target.value)} placeholder="写下临阵策略" aria-label="策略"/>
    </label>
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

function Deck({ path, data, levelId }: {
  path: string; data: ChallengeContext; levelId?: string;
}) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const pair = params.get("pair");
  const step = pair && pairs.includes(pair) ? pairs.indexOf(pair) : levelId ? 0 : 1;
  const deck = useRef<HTMLDivElement>(null);
  const prior = useRef(step);
  const [index, pick] = useState(0);
  const known = new Map(data.my_progress?.cracked_cards.map(c => [c.index, c]));
  const cards = Array.from({ length: data.roster.ability_count }, (_, i) =>
    known.get(i + 1) ?? { index: i + 1, cracked: false });
  const selection = { cards, selected: cards[index] ? index : 0, pick };
  const pending = data.my_challenges.find(r => isInProgress(r.status))?.id;

  useLayoutEffect(() => {
    if (!deck.current || prior.current === step) return;
    const target = step > prior.current ? step + 1 : step;
    prior.current = step;
    (deck.current.children[target] as HTMLElement).focus({ preventScroll: true });
  }, [step]);

  function go(next: number) {
    if (next === 2 && pending) return navigate(`${path}/battle?run=${pending}`);
    setParams({ pair: pairs[next] }, { preventScrollReset: true });
  }

  const sheets = [
    <Scene key="scene" scene={data.scenario}/>,
    <OpponentCard key="opponent" roster={data.roster} level={!!levelId} {...selection} active={step !== 0} go={go}/>,
    <Journal key="journal" data={data} {...selection} path={path} pending={pending} go={go} writing={step === 2}/>,
    <Draft key="draft" path={path} active={step === 2} pending={pending}/>,
  ];
  return <div className={"folio " + (levelId ? "cloud" : "river") + (data.scenario.background.length > 120 ? " extended" : "")}>
    <BackButton to={levelId ? "/levels" : `/scenarios/${data.scenario.slug}`} label={levelId ? "返回关卡列表" : "返回卷"}/>
    <div className="deck-mask">
      <div className="codex__body deck" data-pair={pairs[step]} ref={deck} style={{ "--step": step } as CSSProperties}>
        {sheets.map((content, i) => <article key={i} tabIndex={-1} aria-label={titles[i]}
          className={"codex__sheet " + ["scene", "opponent", "journal", "draft"][i]}
          inert={i < step || i > step + 1}>{content}</article>)}
      </div>
    </div>
  </div>;
}

