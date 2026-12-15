import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { ApiError } from "../api";
import { scenarioQuery } from "../scenarioQueries";
import PageShell from "../components/PageShell";
import { ScrollIcon } from "../components/icons";
import { SealStamp, CloudDivider } from "../components/Ornaments";

type Scenario = { id: string; slug: string; name: string; subtitle: string; introduction: string; background: string; rules: string[]; victory_condition: string; judgement_rules: string[] };
type Roster = { id: string; name: string; owner_name: string; character_bio: string; ability_count: number; challenge_count: number; challenger_win_rate: number | null; first_victory_avg_challenges: number | null };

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
    <Link className="panel scenario-roster-card scenario-roster-card--link" key={roster.id} to={`/scenarios/${scenario.slug}/rosters/${roster.id}`}>
      <header className="scenario-roster-card__head">
        <div>
          <span className="muted">{roster.owner_name}</span>
          <h3>{roster.name}</h3>
        </div>
        <span className="scenario-roster-card__seal"><SealStamp char="阵" size={26} /></span>
      </header>
      <div className="scenario-roster-card__identity">
        <span>{roster.character_bio || "暂无简介"}</span>
      </div>
      <dl className="scenario-roster-card__stats">
        <div><dt>奇术</dt><dd>{roster.ability_count} 门</dd></div>
        <div><dt>胜率</dt><dd>{roster.challenger_win_rate == null ? "暂无" : `${Math.round(roster.challenger_win_rate * 100)}%`}</dd></div>
        <div><dt>首胜</dt><dd>{roster.first_victory_avg_challenges == null ? "暂无" : `${roster.first_victory_avg_challenges.toFixed(1)} 次`}</dd></div>
        <div><dt>对局</dt><dd>{roster.challenge_count} 次</dd></div>
      </dl>
    </Link>
  );
  return (
    <PageShell
      title={scenario.name}
      icon={<ScrollIcon size={22} />}
      subtitle={scenario.subtitle}
      back={{ to: "/scenarios", label: "返回小天下集" }}
      actions={<Link className="btn btn-primary" to={`/scenarios/${scenario.slug}/rosters/new`}>刻印奇人</Link>}
    >
    <section className="scroll-head">
      <div className="scroll-head__lead">
        <p className="scroll-head__summary">{scenario.introduction}</p>
        <p className="scroll-head__bg">{scenario.background}</p>
      </div>
      <div className="scroll-head__rules">
        <div className="scroll-rule">
          <strong>规则</strong>
          <ul>{scenario.rules.map((rule) => <li key={rule}>{rule}</li>)}</ul>
        </div>
        <div className="scroll-rule scroll-rule--judge">
          <strong>挑战者胜利条件</strong>
          <p>{scenario.victory_condition}</p>
          <ul className="scroll-rule__judgement">{scenario.judgement_rules.map((rule) => <li key={rule}>{rule}</li>)}</ul>
        </div>
      </div>
    </section>
    {volume.isError && <p className="err" role="status">卷正文暂时无法更新，当前为上次读取的内容。</p>}
    <section className="scenario-roster-section">
      <div className="scenario-roster-section__head">
        <div>
          <h2>刻印</h2>
        </div>
      </div>
      <CloudDivider />
      {rosterList.isError && <>
        <p className="err" role="alert">暂时无法读取刻印列表。</p>
        <button className="btn btn-ghost" disabled={rosterList.isFetching} onClick={() => void rosterList.refetch()}>重试刻印列表</button>
      </>}
      {rosterList.isPending && <div className="skeleton" style={{ height: 140 }} role="status" aria-label="正在读取刻印" />}
      {rosterList.data && <div className="scenario-roster-grid">
        {rosterList.data.length ? rosterList.data.map(card) : !rosterList.isError && <p className="muted">这一卷还没有刻印。</p>}
      </div>}
    </section>
    </PageShell>
  );
}
