import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { type Panel } from "../guessModel";
import PageShell from "../components/PageShell";
import type { ScenarioDraft } from "../types";

export type Level = { id: string; number: number; name: string; subtitle: string; introduction: string; status: string; available: boolean; passed: boolean };
export type LevelDetailData = Level & {
  scenario: ScenarioDraft; roster: { character_name: string; character_bio: string };
  my_progress: Panel; my_challenges: { id: string; status: string; won: boolean | null; challenger_character_name: string }[];
};

export function Levels() {
  const [rows, setRows] = useState<Level[]>();
  const [error, setError] = useState("");
  useEffect(() => { api<Level[]>("/levels", { cache: "no-store" }).then(setRows).catch(e => setError(e.message)); }, []);
  return <PageShell title="关卡模式" back={{ to: "/home" }}>
    {error && <p className="err">{error}</p>}
    {!rows && !error && <p role="status" aria-busy="true">正在翻阅…</p>}
    {rows?.length === 0 && <p className="muted">暂无开放关卡</p>}
    {!!rows?.length && <div className="ink-catalog art-cloud">
      <div>{rows.map(row => {
        const content = <><span>第 {row.number} 关</span><div><strong>{row.name}</strong>
          <p>{row.subtitle || row.introduction}</p></div>
          <span>{row.passed ? "已通关" : row.available ? "可挑战" : "未解锁 · 请先通过上一关"}</span></>;
        return row.available ? <Link className="level-row" key={row.id} to={`/levels/${row.id}`}>{content}</Link>
          : <div key={row.id} className="level-row is-locked">{content}</div>;
      })}</div>
    </div>}
  </PageShell>;
}
