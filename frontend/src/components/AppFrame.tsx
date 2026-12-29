import { lazy, Suspense, useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { useGuide } from "../guide/context";
import { demo } from "../guide/demo";
import UserMenu from "./UserMenu";
import InkLandscape from "./InkLandscape";
import GuessLayer from "./GuessLayer";
import PageMotion from "./PageMotion";

const MotionPreview = import.meta.env.DEV && new URLSearchParams(location.search).has("motion")
  ? lazy(() => import("./MotionPreview")) : null;

export default function AppFrame({ children }: { children: ReactNode }) {
  const { step, intro } = useGuide();
  const { pathname } = useLocation();
  const path = pathname.startsWith("/yiwenlu/") ? "/yiwenlu" : pathname;
  const main = useRef<HTMLElement>(null);
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    // 名册与卷面之间的焦点由异闻录自己管理。
    const withinBook = previous.current.startsWith("/yiwenlu") && pathname.startsWith("/yiwenlu");
    previous.current = pathname;
    if (withinBook) return;
    window.scrollTo({ top: 0 });
    main.current?.focus({ preventScroll: true });
  }, [pathname]);
  return <div className="app app-redesign">
    <InkLandscape mode={step === "sail" ? "sail"
      : step === "boat" ? "boat" : intro ? "landed" : "idle"} />
    <a className="skip-link" href="#main-content">跳到主要内容</a>
    {!intro && !demo && <UserMenu />}
    <div className="eaves" aria-hidden="true" />
    <main className="container" id="main-content" tabIndex={-1} ref={main}>
      {MotionPreview
        ? <Suspense fallback={null}><MotionPreview path={path}>{children}</MotionPreview></Suspense>
        : <PageMotion path={path}>{children}</PageMotion>}
    </main>
    <GuessLayer />
  </div>;
}
