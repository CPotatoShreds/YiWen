import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../../api";
import type { ScenarioDraft } from "../../types";
import { levelHeading, type Level } from "../Levels";

type Art = { name: string; effect: string; detail: string };
type Draft = ScenarioDraft & { character_name: string; character_bio: string; guidance: string; abilities: Art[] };
const art = (): Art => ({ name: "", effect: "", detail: "" });
const blank: Draft = { name: "", subtitle: "", introduction: "", background: "", rules: [], victory_condition: "",
  judgement_rules: [], character_name: "", character_bio: "", guidance: "", abilities: [art()] };

export function AdminLevels() {
  const [rows, setRows] = useState<Level[]>([]);
  const [error, setError] = useState("");
  const load = () => api<Level[]>("/admin/levels").then(setRows).catch(e => setError(e.message));
  useEffect(() => { void load(); }, []);
  async function publish(id: string) {
    try {
      await api(`/admin/levels/${id}/publish`, { method: "POST" });
      setError("");
      await load();
    } catch (e) { setError((e as Error).message); }
  }
  return <section className="admin-page">
    <div className="admin-toolbar"><div><h2>入世集管理</h2><p>草稿仅管理员可见。</p></div>
      <Link className="btn btn-primary" to="/admin/levels/new">编写篇目</Link></div>
    {error && <p className="err">{error}</p>}
    {rows.map(r => <div className="level-row" key={r.id}><span>{r.number ? levelHeading(r.number) : "待排序"}</span>
      <strong>{r.name}</strong><div className="level-actions">
        <Link className="btn btn-ghost" to={`/admin/levels/${r.id}`}>编辑</Link>
        {r.status === "draft" ? <button className="btn btn-primary" onClick={() => publish(r.id)}>发布草稿</button> : "已发布"}
      </div></div>)}
  </section>;
}

export function EditLevel() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [draft, set] = useState<Draft>(blank);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(!!id);
  const [error, setError] = useState("");
  useEffect(() => {
    if (id) api<Draft & Level>(`/admin/levels/${id}`).then(row => {
      set(row); setLive(row.status === "published"); setBusy(false);
    }).catch(e => setError(e.message));
  }, [id]);
  function field(key: Exclude<keyof Draft, "rules" | "judgement_rules" | "abilities">, label: string, max: number, required = false) {
    const props = { value: draft[key], required, maxLength: max, onChange: (e: {target: {value: string}}) => set({ ...draft, [key]: e.target.value }) };
    return <label className="field">{label}{required ? "" : "（选填）"}
      {max > 120 ? <textarea className="textarea" {...props}/> : <input className="input" {...props}/>}</label>;
  }
  function rules(key: "rules" | "judgement_rules", title: string, hint: string) {
    const rows = draft[key];
    return <section><h3>{title}</h3><p className="muted">{hint}</p>
      {rows.map((v,i) => <div className="level-actions" key={i}>
        <textarea className="textarea" aria-label={`${title}第${i+1}条`} maxLength={500} value={v}
          onChange={e => set({...draft, [key]: rows.map((r,j) => i === j ? e.target.value : r)})}/>
        <button type="button" className="btn btn-ghost"
          onClick={() => set({...draft,[key]:rows.filter((_,j) => i !== j)})}>移除此条</button>
      </div>)}
      <button type="button" className="btn btn-ghost" disabled={rows.length >= 20}
        onClick={() => set({...draft,[key]:[...rows,""]})}>添加{title}</button>
    </section>;
  }
  return <form className="level-editor" onSubmit={async e => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const payload = { ...draft,
        rules: draft.rules.map(r => r.trim()).filter(Boolean),
        judgement_rules: draft.judgement_rules.map(r => r.trim()).filter(Boolean) };
      await api(id ? `/admin/levels/${id}` : "/admin/levels", { method: id ? "PUT" : "POST", body: JSON.stringify(payload) });
      navigate("/admin/levels", { replace: true });
    } catch (cause) { setError((cause as Error).message); setBusy(false); }
  }}>
    <h2>{id ? "编辑篇目" : "编写篇目"}</h2>
    {live && <p>保存后立即生效。变更对手奇术将提示已询问的玩家刷新。</p>}
    <fieldset disabled={busy}>
      {field("name","关名",30,true)}{field("subtitle","副名",60)}{field("introduction","列表介绍",120)}
      <h2>推演背景</h2>
      {field("background","开场背景 · 环境、初始处境与双方已知信息",2000,true)}
      {rules("rules","规则","贯穿整场推演的最高优先级约束，可留空。")}
      {field("victory_condition","胜利目标 · 挑战者要达成什么结果",300,true)}
      {rules("judgement_rules","补充判定","哪些边界情况算达成，哪些不算。可留空。")}
      <h2>固定对手</h2>
      {field("character_name","奇人名称",30,true)}{field("character_bio","公开简介",500)}{field("guidance","行动策略 · 对玩家隐藏",1000)}
      {draft.abilities.map((a,i) => <section className="level-section" key={i}>
        <h3>第 {i+1} 门奇术</h3>
        {(["name","effect","detail"] as const).map(k => <label className="field" key={k}>
          {{name:"术名",effect:"效果",detail:"详述（选填）"}[k]}
          <textarea className="textarea" rows={k === "detail" ? 3 : 1} required={k !== "detail"} maxLength={{name:10,effect:50,detail:500}[k]}
            value={a[k]} onChange={e => set({...draft, abilities:draft.abilities.map((v,j) => i === j ? {...v,[k]:e.target.value} : v)})}/>
        </label>)}
        <div className="level-actions">
          <button type="button" className="btn btn-ghost" disabled={!i} onClick={() => {
            const list = [...draft.abilities]; [list[i-1],list[i]] = [list[i],list[i-1]]; set({...draft,abilities:list});
          }}>上移</button>
          <button type="button" className="btn btn-ghost" disabled={draft.abilities.length === 1} onClick={() => set({...draft,abilities:draft.abilities.filter((_,j) => i !== j)})}>移除奇术</button>
        </div>
      </section>)}
      <button type="button" className="btn btn-ghost" disabled={draft.abilities.length >= 4} onClick={() => set({...draft,abilities:[...draft.abilities,art()]})}>添加奇术</button>
    </fieldset>
    {error && <p className="err">{error}</p>}
    <div className="level-actions"><Link className="btn btn-ghost" to="/admin/levels">返回入世集管理</Link>
      <button className="btn btn-primary" disabled={busy}>{live ? "保存并生效" : "保存草稿"}</button></div>
  </form>;
}
