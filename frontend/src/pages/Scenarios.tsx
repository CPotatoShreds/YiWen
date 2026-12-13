import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import PageShell from "../components/PageShell";
import { scenarioQuery } from "../scenarioQueries";
import { ScrollIcon, UsersIcon } from "../components/icons";
import { EmptyScroll, SealStamp } from "../components/Ornaments";
import type { Scenario } from "../types";

export default function Scenarios() {
  const { data: items, isPending, isError, isFetching, refetch } = useQuery(scenarioQuery<Scenario[]>("/scenarios"));
  return (
    <PageShell
      title="小天下集"
      icon={<ScrollIcon size={22} />}
      subtitle="阅览天下异闻师记录的刻印，使用自己的奇人奇术推演过招"
      back={{ to: "/home", label: "返回首页" }}
    >
      {isError && <>
        <p className="err" role="alert">暂时无法读取卷列表。</p>
        <button className="btn btn-ghost" disabled={isFetching} onClick={() => void refetch()}>重试</button>
      </>}
      {isPending && <div className="skeleton" style={{ height: 260 }} role="status" aria-label="正在读取卷列表" />}
      {!isError && items?.length === 0 && (
        <div className="empty empty--scroll">
          <EmptyScroll size={168} /><h3>尚无已发布的卷</h3><p>卷架空空，待第一位异闻师落笔成卷。</p>
        </div>
      )}
      {!!items?.length && (
        <div className="world-feed">
          {items.map(scenario => (
            <Link className="world-post-row" to={`/scenarios/${scenario.slug}`} key={scenario.id}>
              <span className="world-post-row__seal"><SealStamp char="闻" size={30} /></span>
              <div className="world-post-row__main">
                <h2>{scenario.name}</h2>
                <p>{scenario.introduction}</p>
                <span className="world-post-row__byline muted"><UsersIcon size={14} /> {scenario.subtitle}</span>
              </div>
              <div className="world-post-row__meta"><span className="world-post-row__cue">展卷 <b>→</b></span></div>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}
