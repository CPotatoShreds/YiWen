import type { useFighters } from "../useFighters";
import { CheckIcon, ChevronRightIcon } from "./icons";
import { SealStamp } from "./Ornaments";
import "../pages/Yiwenlu.css";

export function FighterList({ fighters, selected, choose, busy, inspect }: {
  fighters: ReturnType<typeof useFighters>; selected?: string | undefined; choose: (id: string) => void; busy: boolean;
  inspect?: (id: string) => void;
}) {
  const { characters, available, names } = fighters;
  return <div className="codex__list scroll" role="group" aria-label="奇人">
    {characters.isLoading && <p>正在翻阅…</p>}
    {characters.error && <div role="alert">{characters.error.message}
      <button className="btn btn-ghost" onClick={() => void characters.refetch()}>重试名册</button>
    </div>}
    {characters.data && !available.length && <p>暂无装配奇术的奇人</p>}
    {available.map((a) => {
      const arts = a.ability_ids.map((id) => names.get(id)).filter(Boolean).join("　·　");
      const choice = <button key={a.id} aria-pressed={selected === a.id} disabled={busy}
        className={"codex__item" + (inspect ? " ink-slat" : "") + (selected === a.id ? " is-active" : "")}
        onClick={() => choose(a.id)} title={[a.bio, arts].filter(Boolean).join("\n")}>
        <SealStamp char={Array.from(a.name)[0]} className="codex__item-seal" />
        <span className="codex__item-body">
          <b className="codex__item-name">{a.name}</b>
          <span className="codex__item-meta">{arts || `${a.ability_ids.length} 门奇术`}</span>
        </span>
        {selected === a.id && <CheckIcon size={16} />}
      </button>;
      return inspect ? <div className="fighter-row" key={a.id}>
        {choice}
        <button className="fighter-detail" disabled={busy} onClick={() => inspect(a.id)}
          aria-label={`查看${a.name}的异闻录`} title="查看奇人"><ChevronRightIcon size={16} /></button>
      </div> : choice;
    })}
  </div>;
}

export function StrategyField({ value, change, busy, placeholder }: {
  value: string; change: (text: string) => void; busy: boolean; placeholder: string;
}) {
  return <label className="write-field">
    <span>策略<small>{value.length} / 1000</small></span>
    <textarea id="battle-strategy" value={value} disabled={busy} maxLength={1000}
      onChange={(e) => change(e.target.value)} placeholder={placeholder} aria-label="策略" />
  </label>;
}
