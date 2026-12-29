import { useEffect, useLayoutEffect, useRef } from "react";
import { demo } from "../guide/demo";
import { useGuide } from "../guide/context";
import { Link } from "react-router-dom";
import { useAuth } from "../auth";
import { SealStamp } from "../components/Ornaments";
import { ChevronRightIcon, LockIcon } from "../components/icons";

/** 登录后首页：居中问候，三个入口；底景水墨山水由 App 统一铺。 */
export default function Home() {
  const { user, refresh } = useAuth();
  const { active, step, go, replay } = useGuide();
  const actions = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<Element, number>());
  const unlocked = user?.volumes_unlocked;
  const key = "volumes-open:" + user?.id;
  const book = !active || ["gift", "book", "world", "worldIntro", "enter", "lock"].includes(step);
  const levels = !active || step === "worldIntro" || step === "enter" || step === "lock";
  const volumes = !active || step === "lock";
  useLayoutEffect(() => {
    const cards = actions.current?.querySelectorAll(".home-gate__choice:not(.concealed)");
    if (!cards) return;
    const next = new Map<Element, number>();
    const animate = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const card of Array.from(cards)) {
      const x = card.getBoundingClientRect().left;
      next.set(card, x);
      const from = positions.current.get(card);
      if (animate && from !== undefined && Math.abs(from - x) > 1) {
        card.animate([{ translate: (from - x) + "px 0" }, { translate: "0 0" }],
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
  const volumeContent = <>
    <h2>小天下集</h2>
    <span>{unlocked ? "天下异闻，尽汇于此" : "已锁定 · 通过入世集前三篇开启"}</span>
    <i>{unlocked ? <ChevronRightIcon size={19} /> : <LockIcon />}</i>
  </>;
  return (
    <section className="home-gate">
      <span className={active ? "home-gate__seal concealed" : "home-gate__seal"} aria-hidden="true">
        <SealStamp char="异" size={44} />
      </span>
      <h1 className={active ? "section-title concealed" : "section-title"}>{`欢迎回来，${user?.username}`}</h1>
      <div ref={actions} className="home-gate__actions">
        <Link className={"home-gate__choice " + (!levels ? "concealed" : active ? "revealed" : "")} to="/levels" data-initial="入">
          <h2>入世集</h2>
          <span>读万卷书，行万里路</span>
          <i><ChevronRightIcon size={19} /></i>
        </Link>
        {unlocked ? <Link className={"home-gate__choice " + (!volumes ? "concealed" : reveal ? "revealed" : "")} to="/scenarios" data-initial="小"
          onClick={() => { if (step === "waiting") go("volumeInvite", "/scenarios"); }}>{volumeContent}</Link>
          : <div className={"home-gate__choice sealed " + (!volumes ? "concealed" : active ? "revealed" : "")} data-initial="小" aria-disabled="true">{volumeContent}</div>}
        <Link className={"home-gate__choice " + (!book ? "concealed" : active ? "revealed" : "")} to="/yiwenlu" data-initial="异">
          <h2>异闻录</h2>
          <span>奇人奇术，化为己用</span>
          <i><ChevronRightIcon size={19} /></i>
        </Link>
      </div>
    </section>
  );
}
