import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { type Panel } from "../guessModel";
import { ChapterMarkIcon, LockIcon } from "../components/icons";
import PageShell from "../components/PageShell";
import type { ScenarioDraft } from "../types";

export type Level = { id: string; number: number; name: string; subtitle: string; introduction: string; status: string; available: boolean; passed: boolean; all_cracked?: boolean };
export type LevelDetailData = Level & {
  scenario: ScenarioDraft; roster: { character_name: string; character_bio: string };
  my_progress: Panel; my_challenges: { id: string; status: string; won: boolean | null; challenger_character_name: string }[];
};

export function levelHeading(number: number) {
  const digits = "零一二三四五六七八九";
  if (number < 10) return "第" + digits[number] + "篇";
  if (number >= 100) return "第" + number + "篇";
  const tens = Math.floor(number / 10);
  const ones = number % 10;
  return "第" + (tens > 1 ? digits[tens] : "") + "十" + (ones ? digits[ones] : "") + "篇";
}

function LevelStatus({ available, passed, all_cracked: insight = false }: Level) {
  if (!available) {
    const label = "未解锁，须先通过上一篇";
    return <span className="level-row__status" role="img" aria-label={label} title={label}><LockIcon size={19} /></span>;
  }
  if (!passed && !insight) return null;
  const label = [
    passed ? "挑战成功" : "挑战尚未成功",
    insight ? "已看破全部奇术" : "奇术尚未全部看破",
  ].join(" · ");
  return <span className="level-row__status" role="img" aria-label={label} title={label}>
    <ChapterMarkIcon size={29} victory={passed} insight={insight} />
  </span>;
}

export function Levels() {
  const [rows, setRows] = useState<Level[]>();
  const [error, setError] = useState("");
  useEffect(() => { api<Level[]>("/levels", { cache: "no-store" }).then(setRows).catch(e => setError(e.message)); }, []);
  return <PageShell title="入世集" back={{ to: "/home" }}>
    {error && <p className="err">{error}</p>}
    {!rows && !error && <p role="status" aria-busy="true">正在翻阅…</p>}
    {rows?.length === 0 && <p className="muted">暂无开放篇目</p>}
    {!!rows?.length && <div className="ink-catalog art-cloud">
      <div>{rows.map(row => {
        const content = <><span>{levelHeading(row.number)}</span><div><strong>{row.name}</strong>
          <p>{row.subtitle || row.introduction}</p></div>
          <LevelStatus {...row} /></>;
        return row.available ? <Link className="level-row" key={row.id} to={`/levels/${row.id}`}>{content}</Link>
          : <div key={row.id} className="level-row is-locked" aria-disabled="true">{content}</div>;
      })}</div>
    </div>}
  </PageShell>;
}
