import { useState, type FormEvent } from "react";
import { script } from "./script";
import { readDemoCopy, writeDemoCopy, type CueCopy } from "./demoCopy";

export default function DemoCopyEditor({ step, label, applied }: {
  step: string; label: string; applied: () => void;
}) {
  const cue = script[step];
  const [copy, setCopy] = useState<CueCopy>(() => ({ ...cue, ...readDemoCopy()[step] }));
  const [saved, setSaved] = useState(false);

  function update(fields: CueCopy) {
    setCopy(old => ({ ...old, ...fields }));
    setSaved(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const draft: CueCopy = {};
    if (cue.lines) {
      const lines = copy.lines?.map(line => line.trim()).filter(Boolean);
      if (!lines?.length) return;
      draft.lines = lines;
    }
    if (cue.target || cue.hint !== undefined) draft.hint = copy.hint?.trim() ?? "";
    if (cue.title !== undefined) draft.title = copy.title?.trim() || cue.title;
    if (cue.example !== undefined) draft.example = copy.example?.trim() ?? "";
    writeDemoCopy({ ...readDemoCopy(), [step]: draft });
    setSaved(true);
    applied();
  }

  function reset() {
    const drafts = readDemoCopy();
    delete drafts[step];
    writeDemoCopy(drafts);
    setCopy(cue);
    setSaved(false);
    applied();
  }

  return <form className="guide-demo__copy" onSubmit={submit} aria-label={label + "文案"}>
    <p>改稿保存在此浏览器，点击应用后重看这一步。</p>
    {cue.title !== undefined && <label>标题<input value={copy.title ?? ""} onChange={e => update({ title: e.target.value })} /></label>}
    {cue.lines && <label>蓑翁台词（每行一段）<textarea required rows={3} value={copy.lines?.join("\n") ?? ""}
      onChange={e => update({ lines: e.target.value.split("\n") })} /></label>}
    {(cue.target || cue.hint !== undefined) && <label>提示文字<textarea rows={2} value={copy.hint ?? ""}
      onChange={e => update({ hint: e.target.value })} /></label>}
    {cue.example !== undefined && <label>填写范例<textarea rows={2} value={copy.example ?? ""}
      onChange={e => update({ example: e.target.value })} /></label>}
    <div className="guide-demo__copy-actions">
      <button type="submit" className="btn btn-primary">应用到预览</button>
      <button type="button" className="btn btn-ghost" onClick={reset}>恢复此步原文</button>
      {saved && <span role="status">改稿已保存</span>}
    </div>
  </form>;
}
