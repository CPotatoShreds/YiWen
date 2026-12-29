import { useSearchParams } from "react-router-dom";
import InkLandscape from "../components/InkLandscape";
import { ChapterMarkIcon } from "../components/icons";
import { levelHeading } from "./Levels";
import "./MarkPreview.css";

const marks = [
  { name: "浮沫", brush: undefined },
  { name: "回澜", brush: "M8 2.6C2 7.8 3.3 15.4 10.6 15.9C13.9 16 16.4 13.8 17.2 14.5C18.5 16 15.2 20.3 10.1 20.5C2.3 20.8 -1.5 10.3 8 2.6ZM1.3 12.2Q2.1 20.1 11 21.5Q2.2 21.5 1.3 12.2Z" },
  { name: "弦月", brush: "M10.8 1.6C5.2 4.6 2.8 10.7 5.5 15.7C6.9 18.3 9.7 20.2 13.3 20.8C8.1 21.5 3.8 19.1 2.6 14.5C1.2 9.1 4.7 3.8 10.8 1.6Z" },
  { name: "飞白", brush: "M1.7 14.6Q5.1 21.7 15.9 19.1Q10.2 22.8 5.1 20.4Q2.3 18.9 1.7 14.6ZM2.3 12.1Q5.9 19.2 15.5 17.6Q7.4 20.8 3.8 16.7Q2.5 15.3 2.3 12.1Z" },
  { name: "点水", brush: "M3.1 14.2C1.1 10.4 4.7 5.4 10.6 3Q4.7 7.4 3.1 14.2ZM4.6 16.2C5.4 14.2 7.6 15.6 8.8 17.2Q10.1 18.9 13.4 20.1C8.8 20.5 3.7 19.2 4.6 16.2Z" },
  { name: "掠影", brush: "M.7 19.5C5.5 18.8 9.7 12 14.9 11.9Q19.3 11.6 22.9 16.2C17.6 13.2 15.3 17.5 10.8 18.8C7 20.1 3.3 20.4 .7 19.5ZM5.6 17.3Q10.2 11.7 14 11.1Q10.9 12.6 5.6 17.3Z" },
];

const rows = [
  { name: "林间遇匪", victory: true, insight: true, label: "挑战成功 · 全部看破" },
  { name: "擂台比试", victory: true, insight: false, label: "挑战成功" },
  { name: "杀机暗藏", victory: false, insight: true, label: "已看破全部奇术" },
];

export default function MarkPreview() {
  const [params, setParams] = useSearchParams();
  const current = marks.find(mark => mark.name === params.get("style")) ?? marks[0];
  return <div className="app app-redesign">
    <InkLandscape />
    <main className="container mark-preview">
      <header>
        <h1 className="section-title">入世集 · 双鱼</h1>
        <span>朱记胜，白记看破</span>
      </header>
      <div role="group" aria-label="选择笔法" className="mark-options">
        {marks.map(mark => <button type="button" key={mark.name} aria-pressed={mark === current}
          onClick={() => setParams({ style: mark.name }, { replace: true })}>
          <ChapterMarkIcon size={72} victory insight brush={mark.brush} />
          {mark.name}
        </button>)}
      </div>
      <section className="ink-catalog art-cloud" aria-label="篇目示例">
        <div>{rows.map((row, index) => <div className="level-row" key={row.name}>
          <span>{levelHeading(index + 1)}</span>
          <div><strong>{row.name}</strong><p>{row.label}</p></div>
          <span className="level-row__status" role="img" aria-label={row.label}>
            <ChapterMarkIcon size={29} victory={row.victory} insight={row.insight} brush={current.brush} />
          </span>
        </div>)}</div>
      </section>
    </main>
  </div>;
}
