import { useGuide } from "../guide/context";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError, api } from "../api";
import { scenarioQuery } from "../scenarioQueries";
import { useFighters } from "../useFighters";
import { FighterList, StrategyField } from "../components/ChallengeFields";
import PageShell from "../components/PageShell";
import { EmptyScroll } from "../components/Ornaments";

type Scenario = { id: string; slug: string; name: string };

export default function ScenarioComposer() {
  const navigate = useNavigate();
  const { slug = "" } = useParams();
  const guide = useGuide();
  const [characterId, setCharacterId] = useState<string>(() => guide.draft("imprint"));
  const [guidance, setGuidance] = useState<string>(() => guide.draft("guidance"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const backTo = `/scenarios/${encodeURIComponent(slug)}`;
  const volume = useQuery(scenarioQuery<Scenario>(backTo));
  const fighters = useFighters();
  const scenario = volume.data;
  const selected = fighters.available.find(c => c.id === characterId);

  useEffect(() => {
    if (["guidance", "publish"].includes(guide.step) && !characterId) guide.go("imprint");
  }, [guide, characterId]);

  const choose = (id: string) => {
    setCharacterId(id);
    if (guide.step === "imprint") {
      guide.save("imprint", id);
      guide.go("guidance");
    }
  };

  const create = async () => {
    if (!selected) { setError("请先选一位奇人"); return; }
    // 后端此处只收 UUID（scenario_domain.py:310），slug 仅用于读取，不可混用
    if (!scenario?.id) { setError("卷尚未载入，请稍候"); return; }
    setBusy(true);
    setError("");
    try {
      await api(`/creator/scenarios/${scenario.id}/rosters`, { method: "POST", body: JSON.stringify({ character_id: characterId, guidance }) });
      navigate(backTo);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建失败");
    } finally {
      setBusy(false);
    }
  };

  const missing = volume.error instanceof ApiError && volume.error.status === 404;
  if (missing || !scenario) {
    if (volume.isPending) return <div className="skeleton" style={{ height: 260 }} role="status" aria-label="正在读取卷正文" />;
    return (
      <PageShell title={missing ? "这一卷不在架上" : "暂时无法读取卷正文"} back={{ to: "/scenarios", label: "返回小天下集" }}>
        {missing ? (
          <div className="empty empty--scroll composer-empty">
            <EmptyScroll size={150} />
            <p>它可能尚未发布、已被撤下，或链接有误。</p>
            <Link className="btn btn-primary" to="/scenarios">浏览小天下集</Link>
          </div>
        ) : <button className="btn btn-ghost" disabled={volume.isFetching} onClick={() => void volume.refetch()}>重试</button>}
      </PageShell>
    );
  }

  return (
    <PageShell title="刻印奇人" subtitle={scenario.name} back={{ to: backTo, label: "返回卷" }}>
      <section className="codex__body imprint">
        <div className="codex__rail">
          <header><h2>奇人</h2><Link to="/yiwenlu">异闻录</Link></header>
          <FighterList fighters={fighters} selected={characterId} choose={choose} busy={busy} />
        </div>
        <div className="codex__sheet">
          {selected && <header key={selected.id}>
            <h2>{selected.name}</h2>
            <p>{selected.bio}</p>
            <p>{selected.ability_ids.map(id => fighters.names.get(id)).filter(Boolean).join("　·　")}</p>
          </header>}
          <StrategyField value={guidance} change={text => { guide.save("guidance", text); setGuidance(text); }} busy={busy} placeholder="刻印策略（可选）" />
          {error && <p className="err" role="alert">{error}</p>}
          <footer>
            <Link className="btn btn-ghost" to={backTo}>取消</Link>
            <button className="btn btn-primary" disabled={busy || !selected} onClick={() => void create()}>
              {busy ? "正在刻印…" : "刻印"}
            </button>
          </footer>
        </div>
      </section>
    </PageShell>
  );
}
