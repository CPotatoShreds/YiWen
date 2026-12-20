import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../api";
import { scenarioQuery } from "../scenarioQueries";
import PageShell, { BackButton } from "../components/PageShell";
import { ChevronRightIcon } from "../components/icons";
import "./ScenarioDetail.css";
import { SceneRules } from "../components/SceneRules";
import type { Scenario } from "../types";
import { SealStamp } from "../components/Ornaments";

type Roster = { id: string; name: string; character_name: string; owner_name: string; character_bio: string; ability_count: number; challenge_count: number; challenger_win_rate: number | null; first_victory_avg_challenges: number | null };

export default function ScenarioDetail() {
  const { slug = "" } = useParams();
  const path = `/scenarios/${encodeURIComponent(slug)}`;
  const volume = useQuery(scenarioQuery<Scenario>(path));
  const rosterList = useQuery(scenarioQuery<Roster[]>(`${path}/rosters`));
  const scenario = volume.data;
  const missing = volume.error instanceof ApiError && volume.error.status === 404;
  if (missing || !scenario) {
    if (volume.isPending) return <div className="skeleton" style={{ height: 320 }} role="status" aria-label="正在读取卷正文" />;
    return (
      <PageShell title={missing ? "这一卷不在架上" : "暂时无法读取卷正文"} back={{ to: "/scenarios", label: "返回小天下集" }}>
        {!missing && <button className="btn btn-ghost" disabled={volume.isFetching} onClick={() => void volume.refetch()}>重试</button>}
      </PageShell>
    );
  }
  const card = (roster: Roster) => (
    <Link className="scenario-roster-card" key={roster.id} to={`/scenarios/${scenario.slug}/rosters/${roster.id}`}>
      <header className="scenario-roster-card__head">
        <SealStamp char={Array.from(roster.character_name)[0]} size={26} />
        <h3>{roster.character_name}</h3>
        <span className="muted">{roster.owner_name} 刻印</span>
        <ChevronRightIcon size={16} />
      </header>
      <div className="scenario-roster-card__identity">
        <span>{roster.character_bio || "暂无简介"}</span>
      </div>
      <dl className="scenario-roster-card__stats">
        <div><dt>奇术</dt><dd>{roster.ability_count} 门</dd></div>
        <div><dt>挑战者胜率</dt><dd>{roster.challenger_win_rate == null ? "暂无" : `${Math.round(roster.challenger_win_rate * 100)}%`}</dd></div>
        <div><dt>平均首胜</dt><dd>{roster.first_victory_avg_challenges == null ? "暂无" : `${roster.first_victory_avg_challenges.toFixed(1)} 次`}</dd></div>
        <div><dt>对局</dt><dd>{roster.challenge_count} 次</dd></div>
      </dl>
    </Link>
  );
  return (
    <div className="folio">
      <BackButton to="/scenarios" label="返回小天下集" />
      {volume.isError && <p className="err" role="status">卷正文暂时无法更新，当前为上次读取的内容。</p>}
      <div className="volume-spread">
        <section className="volume-scene">
          <SceneRules scene={scenario}>
            <div className="volume-story scroll" tabIndex={0} aria-label="卷首与背景">
              <header>
                <div className="volume-heading">
                  <h1>{scenario.name}</h1>
                  <SealStamp char={Array.from(scenario.name).at(-1)} size={30} />
                </div>
                {scenario.subtitle && <p className="muted">{scenario.subtitle}</p>}
              </header>
              <div className="passage">
                <h2>{scenario.introduction}</h2>
                {scenario.background}
              </div>
            </div>
          </SceneRules>
          <i className="ink-picture art-volumes" aria-hidden="true" />
        </section>
        <section className="scenario-roster-section">
          <header>
            <h2>奇人刻印</h2>
            <Link className="btn btn-primary" to={`/scenarios/${scenario.slug}/rosters/new`}>刻印奇人</Link>
          </header>
          {rosterList.isError && <>
            <p className="err" role="alert">暂时无法读取刻印列表。</p>
            <button className="btn btn-ghost" disabled={rosterList.isFetching} onClick={() => void rosterList.refetch()}>重试刻印列表</button>
          </>}
          {rosterList.isPending && <div className="skeleton" style={{ height: 140 }} role="status" aria-label="正在读取刻印" />}
          {rosterList.data && <div className="scenario-roster-grid">
            {rosterList.data.length ? rosterList.data.map(card) : !rosterList.isError && <p className="muted">这一卷还没有刻印。</p>}
          </div>}
        </section>
      </div>
    </div>
  );
}
