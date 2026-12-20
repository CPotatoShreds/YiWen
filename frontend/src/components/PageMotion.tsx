import { Component, type ReactNode } from "react";
import "./PageMotion.css";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const pending = ".skeleton, .roster-skeleton, [role=status][aria-busy=true]";
const scrollAreas = ".scroll, .codex__list, .codex__sheet, textarea";
const cards = [
  ".home-gate__choice", ".ink-catalog", ".volume-cover", ".volume-spread > section",
  ".codex__body > :is(.codex__rail, .codex__main, .codex__sheet):not([inert])",
  ".settings-workspace > *", ".admin-desk > *", ".me-card", ".auth__card",
  ".scenario-book", ".onboarding-sheet", ".codex__virgin",
].join(",");

type Variation = {
  stagger?: number;
  frame: (piece: HTMLElement, sign: number, count: number) => Keyframe;
};

function ferry(_: HTMLElement, sign: number): Keyframe {
  return { translate: sign * Math.min(innerWidth * .22, 260) + "px 0" };
}

// 只有卡片做位移。卡外题字、返回钮和分隔纹随版心原位淡入淡出。
function animate(page: HTMLElement, enter: boolean, direction: number, variation?: Variation) {
  const pieces = Array.from(page.querySelectorAll<HTMLElement>(cards)).filter(node => {
    const rect = node.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight && rect.width > 0;
  });
  const duration = enter ? 450 : 360;
  const stagger = variation?.stagger ?? 0;
  const fill = enter ? "backwards" : "forwards";
  const fade = page.animate(enter ? [{ opacity: 0 }, {}] : [{}, { opacity: 0 }], {
    duration: duration + Math.min(3, Math.max(0, pieces.length - 1)) * stagger, fill,
    easing: enter ? "cubic-bezier(.18,.5,.35,1)" : "cubic-bezier(.45,0,.72,.63)",
  });
  const sign = enter ? direction : -direction;
  if (stagger && sign < 0) pieces.reverse();
  const moves = pieces.map((piece, i) => {
    const away = (variation?.frame ?? ferry)(piece, sign, pieces.length);
    const rest = away.clipPath ? { clipPath: "inset(0 -24px)" } : {};
    return piece.animate(enter ? [away, rest] : [rest, away], {
      duration, delay: Math.min(3, i) * stagger, fill,
      easing: enter ? "cubic-bezier(.16,.68,.26,1)" : "cubic-bezier(.43,0,.75,.52)",
    });
  });
  return [fade, ...moves];
}

type Props = { path: string; variation?: Variation; slow?: boolean; replay?: number; children: ReactNode };
type Snapshot = { copy: HTMLElement; offsets: number[] } | null;
const main = () => document.getElementById("main-content")!;
const changed = (a: Props, b: Props) => a.path !== b.path || a.replay !== b.replay;

// 在 React 换页前只留一份短暂的静态纸面。新路由立即挂载、取数，不等待退场。
export default class PageMotion extends Component<Props> {
  stop = () => {};

  getSnapshotBeforeUpdate(prev: Props): Snapshot {
    const page = main();
    if (!changed(prev, this.props) || reduced.matches || page.ariaBusy === "true"
      || this.props.path === "/login") return null;
    const copy = document.createElement("div");
    copy.className = "container motion-out";
    copy.inert = true;
    copy.setAttribute("aria-hidden", "true");
    const { top, width } = page.getBoundingClientRect();
    Object.assign(copy.style, { top: top + "px", width: width + "px", opacity: getComputedStyle(page).opacity });
    for (const child of Array.from(page.children)) copy.append(child.cloneNode(true));
    copy.querySelectorAll("[id]").forEach(node => node.removeAttribute("id"));
    copy.querySelectorAll<HTMLInputElement>("input[type=password]").forEach(node => {
      node.removeAttribute("value");
      node.value = "";
    });
    const offsets = Array.from(page.querySelectorAll(scrollAreas), node => node.scrollTop);
    return { copy, offsets };
  }

  componentDidMount() { if (this.props.replay !== undefined) this.start(); }
  componentWillUnmount() { this.stop(); }
  componentDidUpdate(prev: Props, _: unknown, snapshot: Snapshot) {
    if (changed(prev, this.props)) this.start(snapshot, prev.path);
  }

  start(snapshot: Snapshot = null, from = "") {
    this.stop();
    const { variation, slow, path } = this.props;
    if (reduced.matches) return;
    const page = main();
    const back = (path === "/home" && !!from && from !== path) || from.startsWith(path + "/");
    const direction = back ? -1 : 1;
    page.ariaBusy = "true";
    let copy = snapshot?.copy;
    if (snapshot) {
      page.after(snapshot.copy);
      snapshot.copy.querySelectorAll(scrollAreas).forEach((node, i) => node.scrollTop = snapshot.offsets[i]);
    }
    const exit = copy ? animate(copy, false, direction, variation) : [];
    let entry: Animation[] = [];
    let stopped = false;
    let simulate = import.meta.env.DEV && slow;
    const observer = new MutationObserver(check);
    const timer = import.meta.env.DEV && slow ? window.setTimeout(() => { simulate = false; check(); }, 1400) : undefined;

    // 唯一可以等待的画面是山水。命中缓存时在退场完成的同一帧交接。
    function check() {
      if (stopped || copy || simulate) return;
      if (page.querySelector(pending)) {
        observer.observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-busy", "class"] });
        return;
      }
      observer.disconnect();
      page.removeAttribute("aria-busy");
      entry = animate(page, true, direction, variation);
    }

    void Promise.allSettled(exit.map(a => a.finished)).then(() => {
      if (stopped) return;
      copy?.remove();
      copy = undefined;
      exit.length = 0;
      check();
    });
    this.stop = () => {
      stopped = true;
      clearTimeout(timer);
      observer.disconnect();
      page.removeAttribute("aria-busy");
      copy?.remove();
      for (const a of [...exit, ...entry]) a.cancel();
    };
  }
  render() { return this.props.children; }
}
