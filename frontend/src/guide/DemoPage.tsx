import { useEffect, useState } from "react";
import DemoCopyEditor from "./DemoCopyEditor";
import { readDemoCopy } from "./demoCopy";
import { currentGuideStep, script } from "./script";
import { demoGroups, demoSteps } from "./demo";
import "./demo.css";

export default function DemoPage() {
  const params = new URLSearchParams(location.search);
  const initial = demoSteps.find(item => item.step === currentGuideStep(params.get("step") ?? "sail"))?.step ?? "sail";
  const [entry, setEntry] = useState(initial);
  const [current, setCurrent] = useState(initial);
  const [revision, restart] = useState(0);
  const [narrow, setNarrow] = useState(false);
  const [editing, setEditing] = useState(false);
  const [pose, setPose] = useState(params.get("pose") === "standing" ? "standing" : "seated");
  const stepUrl = (step: string) => "/guide-preview/run?step=" + step + "&pose=" + pose;
  const frameUrl = stepUrl(entry);

  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== location.origin || event.source !== document.querySelector("iframe")?.contentWindow) return;
      if (event.data?.type === "guide-preview-step" && typeof event.data.step === "string") setCurrent(event.data.step);
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);

  function jump(step: string) {
    setEntry(step);
    setCurrent(step);
    restart(n => n + 1);
    history.replaceState(null, "", "?step=" + step + "&pose=" + pose);
  }

  const active = demoSteps.find(item => item.step === current);
  const cue = active && script[active.step];
  function exportCopy() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(readDemoCopy(), null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "教程文案改稿.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <main className="guide-demo">
    <header className="guide-demo__bar">
      <h1>教程流程演示</h1>
      <label>跳到步骤 <select value={active?.step ?? ""} onChange={event => jump(event.target.value)}>
        {!active && <option value="" disabled>本段已结束</option>}
        {demoGroups.map(group => <optgroup key={group.name} label={group.name}>
          {Object.entries(group.steps).map(([step, label]) => <option key={step} value={step}>{label}</option>)}
        </optgroup>)}
      </select></label>
      <button className="btn btn-ghost" onClick={() => jump(active?.step ?? entry)}>重看当前步骤</button>
      <button className="btn btn-ghost" onClick={() => jump("sail")}>从头开始</button>
      <button className="btn btn-ghost" aria-pressed={narrow} onClick={() => setNarrow(value => !value)}>
        {narrow ? "宽屏预览" : "手机预览"}
      </button>
      <label>行舟姿态 <select value={pose} onChange={event => {
        const next = event.target.value;
        const step = active?.step ?? entry;
        setPose(next);
        setEntry(step);
        restart(n => n + 1);
        history.replaceState(null, "", "?step=" + step + "&pose=" + next);
      }}>
        <option value="seated">坐姿</option><option value="standing">站姿</option>
      </select></label>
      <a href={stepUrl(active?.step ?? entry)} target="_blank" rel="noreferrer">单独打开此步</a>
      <button className="btn btn-ghost" disabled={!cue || !(cue.lines || cue.hint || cue.target || cue.title)}
        aria-expanded={editing} onClick={() => setEditing(value => !value)}>编辑文案</button>
      <button className="btn btn-ghost" onClick={exportCopy}>导出改稿</button>
      <a href="/ink-style-review" target="_blank" rel="noreferrer">墨迹样式对照</a>
    </header>
    {editing && active && cue && (cue.lines || cue.hint || cue.target || cue.title) &&
      <DemoCopyEditor key={active.step} step={active.step} label={active.label} applied={() => jump(active.step)} />}
    <iframe className={narrow ? "guide-demo__frame is-narrow" : "guide-demo__frame"}
      key={revision} src={frameUrl} title="教程互动预览" />
  </main>;
}
