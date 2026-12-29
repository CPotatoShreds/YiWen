import { useState } from "react";
import { ChevronRightIcon, CheckIcon } from "../components/icons";
import { SealStamp } from "../components/Ornaments";
import "./Yiwenlu.css";
import "./InkStyleReview.css";

type Choice = "keep" | "black" | "";
const storageKey = "ynfight-ink-style-review";
const examples = [
  { id: "level-row", title: "入世集篇目长行", context: "入世集目录，整行悬停", name: "林间遇匪", meta: "第一篇", wide: true },
  { id: "codex-character", title: "奇人名册", context: "异闻录左栏，当前选中的奇人", name: "照溪娘", meta: "溪畔洗镜的少女" },
  { id: "codex-ability", title: "奇术名册", context: "异闻录左栏，当前选中的奇术", name: "借影渡", meta: "借水中倒影换位" },
  { id: "fighter-row", title: "出战奇人", context: "起笔页，选中出战奇人", name: "照溪娘", meta: "借影渡 · 封字诀", wide: true },
  { id: "record-row", title: "往期对局记录", context: "线索与记录页，整行打开往期正文", name: "照溪娘", meta: "先借树木遮身，留心对方起手的动作。", wide: true },
  { id: "carrier", title: "掌握奇术的奇人", context: "奇术详情内，跳转到奇人的长条", name: "照溪娘", meta: "查看奇人", wide: true },
  { id: "create", title: "新建按钮", context: "异闻录左栏，新建奇人或奇术", name: "＋ 新建奇人", primary: true },
  { id: "start", title: "推演起笔按钮", context: "线索页底部，进入推演准备", name: "起笔 ›", primary: true },
  { id: "submit", title: "开始推演按钮", context: "策略填写后提交推演", name: "开始推演", primary: true, wide: true },
  { id: "return", title: "返回按钮", context: "纸面底部的次要操作", name: "‹ 返回", primary: false },
];
const labels = { keep: "保留墨迹", black: "改用黑色", "": "未决定" };

export default function InkStyleReview() {
  const [choices, setChoices] = useState<Record<string, Choice>>(() => {
    try { return JSON.parse(localStorage.getItem(storageKey) || "{}"); } catch { return {}; }
  });
  const [state, setState] = useState<"selected" | "hover">("selected");
  const [notice, setNotice] = useState("");
  function choose(id: string, choice: Choice) {
    const next = { ...choices, [id]: choice };
    setChoices(next);
    localStorage.setItem(storageKey, JSON.stringify(next));
  }
  function exportChoices() {
    const result = examples.map(item => ({ id: item.id, component: item.title, choice: labels[choices[item.id] || ""] }));
    const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "墨迹样式选择.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("选择已导出");
  }
  return <main className="ink-style-review">
    <header>
      <h1>墨迹样式调整</h1>
      <p>逐项比较两种样式。选择会保存在此浏览器，改动可导出。</p>
      <div className="ink-style-review__tools">
        <label>展示状态 <select value={state} onChange={event => setState(event.target.value as typeof state)}>
          <option value="selected">选中</option><option value="hover">悬停</option>
        </select></label>
        <button className="btn btn-ghost" onClick={exportChoices}>导出选择</button>
        <a href="/guide-preview">返回教程演示</a>
        <span role="status">{notice}</span>
      </div>
    </header>
    {examples.map(item => <section key={item.id} className="ink-style-review__item">
      <div className="ink-style-review__heading"><h2>{item.title}</h2><span>{item.context}</span></div>
      <div className="ink-style-review__variants">
        {(["keep", "black"] as const).map(variant => <div key={variant}>
          <p>{variant === "keep" ? "墨迹" : "黑色斜边"}</p>
          <div className={"ink-style-review__sample codex__body sample-" + item.id}>
            <button type="button" className={`ink-style-sample ${variant === "black" ? "ink-style-sample--black" : "ink-style-sample--brush"} ${item.primary ? "is-primary" : ""} ${item.wide ? "is-wide" : ""} ${state === "hover" ? "is-hover" : "is-selected"}`}>
              {item.id === "record-row" ? <><span className="ink-style-sample__verdict">胜</span><span className="ink-style-sample__identity"><b>{item.name}<time>昨日 · 子时</time></b><small>{item.meta}</small></span><ChevronRightIcon size={16} /></>
                : item.id === "level-row" ? <><small className="ink-style-sample__ordinal">{item.meta}</small><b>{item.name}</b><ChevronRightIcon size={16} /></>
                : item.meta ? <><SealStamp char={item.name.slice(0, 1)} size={23} /><span className="ink-style-sample__identity"><b>{item.name}</b><small>{item.meta}</small></span>{item.id === "fighter-row" ? <CheckIcon size={16} /> : item.id === "carrier" ? <ChevronRightIcon size={16} /> : null}</>
                : <span>{item.name}</span>}
            </button>
          </div>
        </div>)}
      </div>
      <fieldset className="ink-style-review__choices"><legend>此处采用</legend>
        {(["", "keep", "black"] as const).map(value => <label key={value}>
          <input type="radio" name={item.id} value={value} checked={(choices[item.id] || "") === value} onChange={() => choose(item.id, value)} />{labels[value]}
        </label>)}
      </fieldset>
    </section>)}
  </main>;
}
