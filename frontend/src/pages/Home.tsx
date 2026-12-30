import { useEffect, useLayoutEffect, useRef } from "react";
import { demo } from "../guide/demo";
import { useGuide } from "../guide/context";
import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { SealStamp } from "../components/Ornaments";
import { LockIcon } from "../components/icons";
import HomeEntry from "./HomeEntry";
import "./Home.css";

/** 登录后首页：居中问候，三个入口；底景水墨山水由 App 统一铺。 */
export default function Home() {
  const { user, refresh } = useAuth();
  const { active, step, go, replay } = useGuide();
  const actions = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<Element, DOMRect>());
  const unlocked = user?.volumes_unlocked;
  const key = "volumes-open:" + user?.id;
  const book = !active || ["gift", "book", "world", "worldIntro", "enter", "lock"].includes(step);
  const levels = !active || step === "worldIntro" || step === "enter" || step === "lock";
  const volumes = !active || step === "lock";
  useLayoutEffect(() => {
    const cards = actions.current?.querySelectorAll(".home-entry:not(.concealed)");
    if (!cards) return;
    const next = new Map<Element, DOMRect>();
    const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const card of Array.from(cards)) {
      const rect = card.getBoundingClientRect();
      next.set(card, rect);
      const from = positions.current.get(card);
      if (animate && from && (from.x !== rect.x || from.y !== rect.y)) {
        card.animate([{ translate: `${from.x - rect.x}px ${from.y - rect.y}px` }, { translate: "0 0" }],
          { duration: 440, easing: "ease-out" });
      }
    }
    positions.current = next;
  }, [book, levels, volumes]);
  const reveal = unlocked && !active && !localStorage.getItem(key);
  useEffect(() => {
    if (!replay && !unlocked && !active) void refresh();
  }, [refresh, unlocked, active, replay]);
  useEffect(() => {
    if (reveal && !replay && !demo) localStorage.setItem(key, "1");
  }, [reveal, key, replay]);
  return (
    <section className="home-gate home-entrance" data-guided={active || undefined}>
      {!active && <>
        <span className="home-gate__seal" aria-hidden="true">
          <SealStamp char="异" size={44} />
        </span>
        <h1 className="section-title">{`欢迎回来，${user?.username}`}</h1>
      </>}
      <div ref={actions} className="home-gate__actions">
        <Link className={"home-entry " + (!levels ? "concealed" : active ? "revealed" : "")} to="/levels">
          <HomeEntry title="入世集" />
        </Link>
        {unlocked ? <Link className={"home-entry " + (!volumes ? "concealed" : reveal ? "revealed" : "")} to="/scenarios"
          onClick={() => { if (step === "waiting") go("volumeInvite", "/scenarios"); }}>
          <HomeEntry title="小天下集" />
        </Link> : <div className={"home-entry sealed " + (!volumes ? "concealed" : active ? "revealed" : "")} aria-disabled="true">
          <HomeEntry title="小天下集" />
          <small className="home-entry__lock"><LockIcon size={14} />已锁定 · 通过入世集前三篇开启</small>
        </div>}
        <Link className={"home-entry " + (!book ? "concealed" : active ? "revealed" : "")} to="/yiwenlu">
          <HomeEntry title="异闻录" />
        </Link>
      </div>
    </section>
  );
}
