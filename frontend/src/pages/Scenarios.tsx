import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import PageShell from "../components/PageShell";
import { scenarioQuery } from "../scenarioQueries";
import { ScrollIcon, ChevronRightIcon } from "../components/icons";
import { EmptyScroll, SealStamp } from "../components/Ornaments";
import type { Scenario } from "../types";
import "./Scenarios.css";

export default function Scenarios() {
  const { data: items, isPending, isError, isFetching, refetch } = useQuery(scenarioQuery<Scenario[]>("/scenarios"));
  return (
    <PageShell
      title="小天下集"
      icon={<ScrollIcon size={22} />}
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
        <div className="volume-gallery">
          {items.map(scenario => (
            <Link className="volume-cover art-river" to={`/scenarios/${scenario.slug}`} key={scenario.id}>
              <header>
                <h2>{scenario.name}</h2>
                <SealStamp char={Array.from(scenario.name)[0]} size={28} />
              </header>
              {scenario.subtitle && <span>{scenario.subtitle}</span>}
              <p>{scenario.introduction}</p>
              <i className="ink-picture" aria-hidden="true" />
              <strong>入卷<ChevronRightIcon size={16} /></strong>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}
