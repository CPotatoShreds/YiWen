import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { RefreshIcon, XIcon } from "./icons";
import PageMotion from "./PageMotion";
import "./MotionPreview.css";

const styles = { ferry: "横渡", leaves: "散页", mist: "淡墨", scroll: "对开" };
type Style = keyof typeof styles;
const choices = Object.keys(styles) as Style[];
const initial = new URLSearchParams(location.search).get("motion");

const variations = {
  ferry: undefined,
  leaves: {
    stagger: 48,
    frame: (_: HTMLElement, sign: number) => ({
      translate: "0 " + sign * Math.min(innerHeight * .15, 145) + "px", opacity: 0,
    }),
  },
  mist: { frame: (_: HTMLElement, sign: number) => ({ scale: 1 + sign * .04, filter: "blur(3px)" }) },
  scroll: {
    frame: (piece: HTMLElement, _: number, count: number) => {
      const rect = piece.getBoundingClientRect();
      const x = rect.left + rect.width / 2 - innerWidth / 2;
      if (Math.abs(x) > innerWidth * .1) return { translate: Math.sign(x) * Math.min(innerWidth * .22, 260) + "px 0" };
      if (count > 1) return { translate: rect.top < innerHeight / 2 ? "0 -15vh" : "0 15vh" };
      return { clipPath: "inset(0 50%)" };
    },
  },
};

export default function MotionPreview({ children, path }: { children: ReactNode; path: string }) {
  const [params, setParams] = useSearchParams();
  const [style, setStyle] = useState<Style | null>(choices.find(s => s === initial) ?? "ferry");
  const [replay, repeat] = useState(0);
  const [slow, setSlow] = useState(false);
  function close() {
    setStyle(null);
    if (params.has("motion")) {
      const next = new URLSearchParams(params);
      next.delete("motion");
      setParams(next, { replace: true });
    }
  }
  return <>
    <PageMotion path={path} variation={style ? variations[style] : undefined} slow={!!style && slow} replay={replay}>{children}</PageMotion>
    {style && createPortal(<>
      <div className="motion-tools" role="group" aria-label="转场预览">
        {choices.map(key => <button key={key} aria-pressed={style === key}
          onClick={() => { setStyle(key); repeat(replay + 1); }}>{styles[key]}</button>)}
        <button title="模拟慢加载" aria-pressed={slow}
          onClick={() => { setSlow(!slow); repeat(replay + 1); }}>慢载</button>
        <button aria-label="重播" title="重播" onClick={() => repeat(replay + 1)}><RefreshIcon size={16} /></button>
        <button aria-label="退出预览" title="退出预览" onClick={close}><XIcon size={16} /></button>
      </div>
    </>, document.body)}
  </>;
}
