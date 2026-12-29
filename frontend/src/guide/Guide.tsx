import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { clearApiCache, request } from "../api";
import { useAuth, type User } from "../auth";
import { setRehearsal } from "./rehearsal";
import { chapters, script, type Chapter } from "./script";
import { Context, type Progress } from "./context";
import { BOAT_ARRIVAL_MS } from "../components/boatMotion";
import { currentGuideStep } from "./script";
import { demo } from "./demo";
import { presets } from "./script";
import { readDemoCopy } from "./demoCopy";
import { Overlay } from "./Overlay";
import "./guide.css";

export function GuideProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return <Session key={user?.id ?? "guest"} user={user}>{children}</Session>;
}

function Session({ user, children }: { user: User | null; children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const key = "ferryman:" + user?.id;
  const [progress, setProgress] = useState<Progress>(() => {
    const pending = user && !demo && localStorage.getItem(key);
    const saved: Progress = pending ? JSON.parse(pending) : user?.guide ?? { step: "done", path: "/home" };
    return { ...saved, step: currentGuideStep(saved.step) };
  });
  const [demoCopy] = useState(() => demo ? readDemoCopy() : {});
  const [replay, setReplay] = useState<Chapter | null>(null);
  const [offline, setOffline] = useState(false);
  const previous = useRef(progress);
  const latest = useRef(progress);
  const move = (next: Progress) => {
    latest.current = next;
    setProgress(next);
  };
  const queue = useRef(Promise.resolve());
  const { step, path, pair } = progress;
  const active = !!user && Object.hasOwn(script, step) && (!path.startsWith("/scenarios") || user.volumes_unlocked);
  const intro = active && ["sail", "boat", "meet", "gift", "book"].includes(step);
  useEffect(() => {
    if (demo && user && window.parent !== window) {
      window.parent.postMessage({ type: "guide-preview-step", step }, location.origin);
    }
  }, [step, user]);
  const second = step === "volumeInvite" || path.startsWith("/scenarios");

  const sync = useCallback(() => {
    const body = localStorage.getItem(key);
    if (!body) return;
    queue.current = queue.current.then(async () => {
      if (localStorage.getItem(key) !== body) return;
      try {
        await request("/auth/me/guide", { method: "PUT", body, keepalive: true });
        if (localStorage.getItem(key) === body) localStorage.removeItem(key);
        setOffline(false);
      } catch { setOffline(true); }
    });
  }, [key]);
  useEffect(() => {
    if (!user || demo) return;
    sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [sync, user]);
  useEffect(() => () => { if (!demo) setRehearsal(null); }, []);

  const draftKey = key + ":draft";
  const sampleDrafts = useRef<Record<string, string>>({
    ...(demo?.step === "saveHero" ? { character: JSON.stringify({
      name: presets[0].name, bio: presets[0].bio, effect: "", detail: "", ability_ids: [],
    }) } : {}),
    ...(demo?.step === "saveArt" ? { ability: JSON.stringify({
      name: presets[0].art, effect: presets[0].effect, detail: presets[0].detail, bio: "", ability_ids: [],
    }) } : {}),
    ...(demo?.step === "submitGuess" ? { guess: script.guess.example! } : {}),
    ...(demo && ["guidance", "publish"].includes(demo.step) ? { imprint: "hero" } : {}),
  });
  const draft = (field: string) => demo ? sampleDrafts.current[field] ?? "" :
    replay || !active ? "" : JSON.parse(localStorage.getItem(draftKey) ?? "{}")[field] ?? "";
  const save = (field: string, value: string) => {
    if (demo) { sampleDrafts.current[field] = value; return; }
    if (!replay && active) localStorage.setItem(draftKey, JSON.stringify({
      ...JSON.parse(localStorage.getItem(draftKey) ?? "{}"), [field]: value,
    }));
  };

  const start = (chapter: Chapter) => {
    if (chapter === "volumes" && !user?.volumes_unlocked) return;
    const target = chapters.find(item => item[1] === chapter)![2];
    previous.current = progress;
    setRehearsal(chapter);
    clearApiCache();
    setReplay(chapter);
    move({ step: chapter, path: target });
    navigate(target);
  };

  const go = useCallback((next: string, destination = path, choice = pair) => {
    // A late save or battle response must not restart a tutorial the player exited.
    if (latest.current !== progress) return;
    if (replay && (next === "done" || next === "waiting" ||
      (replay === "sail" && next === "createHero") ||
      (replay === "createHero" && next === "world") ||
      (replay === "world" && next === "lock"))) {
      clearApiCache();
      setRehearsal(null);
      setReplay(null);
      move(previous.current);
      navigate("/settings", { replace: true });
      return;
    }
    const target = destination.startsWith("?") ? pathname + destination : destination;
    const newProgress = { step: next, path: target, pair: choice ?? null };
    move(newProgress);
    if (script[next] && target !== pathname + search) navigate(target, { replace: true });
    if (!replay && !demo) {
      localStorage.setItem(key, JSON.stringify(newProgress));
      if (!script[next]) localStorage.removeItem(draftKey);
      sync();
    }
  }, [progress, path, pair, key, draftKey, navigate, replay, pathname, search, sync]);

  // Each checkpoint includes the actual screen, including the selected pair or run.
  useEffect(() => {
    if (!active || pathname + search === path) return;
    navigate(path, { replace: true });
  }, [active, path, pathname, search, navigate]);
  useEffect(() => {
    if (step !== "sail") return;
    const timer = window.setTimeout(() => go("boat"), matchMedia("(prefers-reduced-motion: reduce)").matches ? 200 : BOAT_ARRIVAL_MS);
    return () => clearTimeout(timer);
  }, [step, go]);

  const finish = () => {
    go(second ? "done" : "waiting", "/home");
    if (!replay && step === "publish") navigate("/scenarios", { replace: true });
  };
  const value = { ...progress, go, start, active, intro, replay, finish, draft, save };
  const cue = demo ? { ...script[step], ...demoCopy[step] } : script[step];
  return <Context.Provider value={value}>
    {children}
    {active && <Overlay key={step} cue={cue} offline={offline} retry={sync} />}
  </Context.Provider>;
}
