import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import InkLandscape from "../components/InkLandscape";
import { SealStamp } from "../components/Ornaments";
import { ChevronRightIcon, ScrollIcon } from "../components/icons";
import PageShell from "../components/PageShell";
import { Impression, ImpressionDefs } from "./CoverImpressions";
import "./Scenarios.css";
import "./CoverPreview.css";
import "./BindingPreview.css";

const designs = { leaf: "翻页", stroke: "落笔", open: "留白", print: "透字", index: "篇目" };
const edges = { stack: "叠页", spine: "圆脊", arc: "弧口" };
const printList = "/cover-preview?style=print&page=volumes";
const edgeUrl = (key: string) => `${printList}&edge=${key}`;
const gates = [
  ["入世集", "读万卷书，行万里路", "/levels"],
  ["小天下集", "天下异闻，尽汇于此", "/scenarios"],
  ["异闻录", "奇人奇术，化为己用", "/yiwenlu"],
];
const samples = [
  ["夜渡听潮", "一灯照水，一苇过江", "暮色四合，渡口的末班船正要离岸。你须在第三声钟响之前，把一封未署名的信送到江心。"],
  ["山行", "林深不知处", "山道尽头，蒙面人横刀拦路。小溪绕过脚下的碎石。"],
  ["长街灯火未阑", "一城灯影，万户人家", "今夜城门早闭，街市却比平日热闹。有人说，子时之前，城中有一盏灯绝不能熄。"],
];

const bindings = { fan: "错页", ribbon: "朱签", cloth: "包脊", curl: "掀角", tab: "夹笺", spread: "对开" };
const prints = { lacquer: "朱漆", frost: "霜纸", stele: "碑拓", brush: "飞白", moon: "月蚀", fanleaf: "丹扇" };

function BindingPreview({ binding, volumes, print }: { binding: string; volumes: boolean; print: boolean }) {
  useEffect(() => { window.scrollTo(0, 0); }, [binding, volumes]);
  const compare = binding === "all";
  const options = print ? prints : bindings;
  const url = (key: string, list = volumes) => `/cover-preview?${print ? "print" : "binding"}=${key}${list ? "&page=volumes" : ""}`;
  const card = (key: string, index: number, name?: string) => {
    const [title, subtitle] = volumes ? samples[index] : gates[index];
    const path = gates[index][2];
    const content = <>
      {print && key in prints && <Impression design={key} initial={volumes ? "" : title[0]} />}
      <h2>{title}</h2><span>{subtitle}</span>
      {volumes ? <><p>{samples[index][2]}</p><strong>入卷<ChevronRightIcon size={16} /></strong></>
        : <i><ChevronRightIcon size={19} /></i>}
    </>;
    const cardClass = volumes ? "volume-cover" : "home-gate__choice";
    return <div className={print && key in prints ? "binding impression" : "binding"} key={`${key}-${title}`} data-binding={key}>
      {name ? <Link className={cardClass} data-initial={title[0]} to={url(key)}
        aria-label={`预览${name}`}>{content}</Link>
        : volumes ? <article className={cardClass}>{content}</article>
        : <Link className={cardClass} data-initial={title[0]} to={path === "/scenarios" ? url(key, true) : path}>{content}</Link>}
    </div>;
  };
  return <div className="app app-redesign binding-preview">
    <InkLandscape />
    {print && <ImpressionDefs />}
    <nav className="binding-bar" aria-label="装帧预览">
      <div>
        <Link to={url(binding, false)} aria-current={!volumes ? "page" : undefined}>首页</Link>
        <Link to={url(binding, true)} aria-current={volumes ? "page" : undefined}>卷列表</Link>
      </div>
      <div>{Object.entries({ all: "同览", original: "现版", ...options }).map(([key, name]) =>
        <Link key={key} to={url(key)} aria-current={binding === key ? "true" : undefined}>{name}</Link>)}</div>
    </nav>
    <main className="container">
      {compare ? <div className="binding-grid">
        {Object.entries(options).map(([key, name]) => <section key={key}>
          <h2><Link to={url(key)}>{name}<ChevronRightIcon size={15} /></Link></h2>
          {card(key, volumes ? 0 : 1, name)}
        </section>)}
      </div> : volumes ? <PageShell title="小天下集" icon={<ScrollIcon size={22} />}
        back={{ to: url(binding, false), label: "返回首页" }} actions={<span className="muted">示例卷，仅供预览</span>}>
        <div className="volume-gallery">{samples.map((_, i) => card(binding, i))}</div>
      </PageShell> : <section className="home-gate">
        <SealStamp char="异" size={44} />
        <h1 className="section-title">欢迎回来，枕溪</h1>
        <div className="home-gate__actions">{gates.map((_, i) => card(binding, i))}</div>
      </section>}
    </main>
  </div>;
}

function VolumeSample({ sample, stroke }: { sample: string[]; stroke?: boolean }) {
  const [title, subtitle, intro] = sample;
  return <article className={stroke ? "volume-cover" : "proof"} data-initial={title[0]}>
    <h2>{title}</h2><span>{subtitle}</span>
    <p>{intro}</p>
    <strong>入卷<ChevronRightIcon size={17} /></strong>
  </article>;
}

export default function CoverPreview() {
  const [params, setParams] = useSearchParams();
  const volumes = params.get("page") === "volumes";
  const binding = params.get("print") || params.get("binding");
  if (binding) return <BindingPreview binding={binding} volumes={volumes} print={params.has("print")} />;
  const style = params.get("style") || (volumes ? "stroke" : "print");
  const printVolumes = volumes && style === "print";
  const edge = printVolumes ? params.get("edge") : null;
  const home = params.has("style") ? "/cover-preview?style=" + style : "/cover-preview";
  const list = params.has("style") ? home + "&page=volumes" : "/cover-preview?page=volumes";
  return <div className="app app-redesign cover-preview" data-style={style}>
    <InkLandscape />
    <div className="eaves" aria-hidden="true" />
    <main className="container">
      {volumes ? <PageShell title="小天下集" icon={<ScrollIcon size={22} />} back={{ to: home, label: "返回首页" }}
        actions={<span className="muted">示例卷，仅供预览</span>}>
        <div className={style === "stroke" ? "volume-gallery" : "proofs proofs--volumes"} data-edges={edge}>
          {edge === "all" ? Object.entries(edges).map(([key, name]) =>
            <Link className="edge-option" key={key} to={edgeUrl(key)} onClick={() => window.scrollTo(0, 0)}>
              <span>{name}<ChevronRightIcon size={15} /></span>
              <div className="volume-edge" data-edge={key}><VolumeSample sample={samples[0]} /></div>
            </Link>)
            : samples.map(sample => edge
              ? <div key={sample[0]} className="volume-edge" data-edge={edge}><VolumeSample sample={sample} /></div>
              : <VolumeSample key={sample[0]} sample={sample} stroke={style === "stroke"} />)}
        </div>
      </PageShell> : <section className="home-gate">
        <SealStamp char="异" size={44} />
        <h1 className="section-title">欢迎回来，枕溪</h1>
        <div className={style === "print" ? "home-gate__actions" : "proofs proofs--home"}>
          {gates.map(([title, subtitle, path]) =>
            <Link key={title} to={path === "/scenarios" ? list : path} className={style === "print" ? "home-gate__choice" : "proof"} data-initial={title[0]}>
              <h2>{title}</h2><span>{subtitle}</span>
              {style === "print" ? <i><ChevronRightIcon size={19} /></i> : <strong><ChevronRightIcon size={19} /></strong>}
            </Link>)}
        </div>
      </section>}
    </main>
    {edge ? <nav className="proof-controls" aria-label="透字卷形">
      <div>{Object.entries({ all: "同览", ...edges }).map(([key, name]) =>
        <Link key={key} to={edgeUrl(key)} aria-current={edge === key ? "page" : undefined}>{name}</Link>)}</div>
      <div><Link to={printList}>原透字</Link></div>
    </nav> : <nav className="proof-controls" aria-label="卡片预览">
      <div>{Object.entries(designs).map(([value, label]) =>
        <button key={value} aria-pressed={style === value} onClick={() => {
          setParams({ style: value, page: volumes ? "volumes" : "home" }, { replace: true });
          window.scrollTo(0, 0);
        }}>{label}</button>)}</div>
      <div>
        <Link to={home} aria-current={!volumes ? "page" : undefined}>首页</Link>
        <Link to={list} aria-current={volumes ? "page" : undefined}>卷列表</Link>
        {printVolumes && <Link to={edgeUrl("all")}>卷形对比</Link>}
      </div>
    </nav>}
  </div>;
}
