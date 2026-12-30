import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useGuide } from "./context";
import { presets, type Cue } from "./script";

function Speech({ cue }: { cue: Cue }) {
  const { go, pair } = useGuide();
  const [line, setLine] = useState(0);
  const text = cue.lines![line];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [count, setCount] = useState(reduced ? text.length : 0);
  const complete = count >= text.length;
  useEffect(() => {
    if (complete) return;
    const timer = setInterval(() => setCount(n => n + 1), 42);
    return () => clearInterval(timer);
  }, [line, complete]);

  function advance() {
    if (!complete) setCount(text.length);
    else if (line + 1 < cue.lines!.length) {
      setLine(line + 1);
      setCount(reduced ? Infinity : 0);
    } else if (!cue.choice) go(cue.next!, cue.route);
  }
  const hero = cue.choice === "hero";
  function fillPreset(index = Math.floor(Math.random() * presets.length)) {
    go(cue.next!, undefined, index);
  }
  return <section className="guide-speech" aria-label="蓑翁对话">
    <div className="guide-portrait" aria-hidden="true" />
    <button className="guide-line" onClick={advance} aria-label={complete ? "继续对话" : "显示整句"}>
      <strong>蓑翁</strong><span>{text.slice(0, count)}</span>
      {!cue.choice && complete && <small aria-hidden="true">▾</small>}
    </button>
    {cue.choice && complete && <div className="guide-choices">
      <button className="btn btn-primary" onClick={() => fillPreset()}>随机生成</button>
      {!hero && pair != null && <button className="btn btn-ghost" onClick={() => fillPreset(pair)}>使用配套奇术</button>}
      <button className="btn btn-ghost" onClick={() => go(cue.next!, undefined, null)}>自行编写</button>
    </div>}
  </section>;
}

export function Overlay({ cue, offline, retry }: { cue: Cue; offline: boolean; retry: () => void }) {
  const { go, step, finish, replay } = useGuide();
  const ring = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLElement | null>(null);
  const [speechReady, setSpeechReady] = useState(false);
  const [available, setAvailable] = useState(false);
  const [missing, setMissing] = useState(false);
  const [valid, setValid] = useState(false);
  const invite = step === "volumeInvite";

  useLayoutEffect(() => {
    let raf = 0;
    let readySince: number | undefined;
    const timer = window.setTimeout(() => {
      if (cue.target && !target.current && step !== "battle") setMissing(true);
    }, 4000);
    function follow() {
      const main = document.getElementById("main-content");
      const transitioning = main?.ariaBusy === "true" || main?.getAnimations().some(animation => animation.playState === "running");
      const editingReady = !cue.choice || main?.querySelector(".codex__name-input");
      const surface = cue.readyOn ? main?.querySelector<HTMLElement>(cue.readyOn) : null;
      const surfaceReady = !cue.readyOn || (surface?.checkVisibility({ visibilityProperty: true }) &&
        (surface.closest("article") ?? surface).getAnimations().every(animation => animation.playState !== "running"));
      if (!transitioning && editingReady && surfaceReady) readySince ??= performance.now();
      else readySince = undefined;
      const ready = readySince !== undefined && performance.now() - readySince >= (cue.lines ? 300 : 0);
      if (cue.lines && ready) setSpeechReady(true);
      const el = ready && cue.target
        ? Array.from(document.querySelectorAll<HTMLElement>(cue.target))
            .find(node => !node.closest(".motion-out, [inert]") && node.checkVisibility({ visibilityProperty: true })) ?? null
        : null;
      if (el !== target.current) {
        target.current = el;
        setAvailable(!!el);
        if (el) setMissing(false);
        if (el) {
          const inputs = cue.inputs ? Array.from(main?.querySelectorAll<HTMLInputElement>(cue.inputs) ?? []) : [];
          const incomplete = inputs.some(input => input.required && !input.value.trim());
          if (!incomplete) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          if (cue.field) el.focus({ preventScroll: true });
        }
      }
      if (el && ring.current) {
        const r = el.getBoundingClientRect();
        const height = window.visualViewport?.height ?? innerHeight;
        const top = window.visualViewport?.offsetTop ?? 0;
        const diameter = el.matches(".home-entry")
          ? r.width * 1.16
          : Math.max(44, Math.min(124, Math.hypot(r.width, r.height) + 8));
        const x = r.left + (r.width - diameter) / 2;
        const y = r.top + (r.height - diameter) / 2;
        Object.assign(ring.current.style, {
          width: diameter + "px", height: diameter + "px", visibility: "visible",
          transform: "translate(" + x + "px," + y + "px)",
        });
        if (hint.current) {
          const viewport = window.visualViewport;
          const left = viewport?.offsetLeft ?? 0;
          const width = viewport?.width ?? innerWidth;
          const { offsetWidth: hintWidth, offsetHeight: hintHeight } = hint.current;
          const margin = 12;
          const gap = 12;
          const minY = top + margin;
          const maxY = Math.max(minY, top + height - hintHeight - margin);
          const roomAbove = r.top - minY;
          const roomBelow = top + height - margin - r.bottom;
          const above = roomAbove >= hintHeight + gap
            ? roomBelow < hintHeight + gap || roomAbove > roomBelow
            : roomBelow < hintHeight + gap && roomAbove > roomBelow;
          const targetY = above ? r.top - hintHeight - gap : r.bottom + gap;
          const minX = left + margin;
          const maxX = Math.max(minX, left + width - hintWidth - margin);
          const targetX = r.left + (r.width - hintWidth) / 2;
          Object.assign(hint.current.style, {
            left: Math.max(minX, Math.min(maxX, targetX)) + "px",
            top: Math.max(minY, Math.min(maxY, targetY)) + "px",
            transform: "none",
            visibility: "visible",
          });
        }
        const input = el as HTMLInputElement;
        setValid(!cue.field || (!input.disabled && (cue.field === "optional" || !!input.value.trim())));
      }
      if (cue.target || (cue.lines && !ready)) raf = requestAnimationFrame(follow);
    }
    follow();
    function fence(e: Event) {
      const el = e.target as HTMLElement;
      const control = layer.current?.contains(el);
      const focused = target.current?.contains(el) && (!cue.options || el.closest(cue.options));
      const key = e instanceof KeyboardEvent ? e.key : "";
      const allowedInput = cue.inputs && el.matches(cue.inputs);
      if (key === "Tab") {
        const options = Array.from(layer.current!.querySelectorAll<HTMLElement>("button:enabled"));
        if (target.current && !cue.observe) {
          if (cue.options) options.unshift(...Array.from(target.current.querySelectorAll<HTMLElement>(cue.options)));
          else options.unshift(target.current);
        }
        if (cue.inputs) options.unshift(...Array.from(document.querySelectorAll<HTMLElement>(cue.inputs))
          .filter(input => !input.matches(":disabled") && !input.closest("[inert]") && input.checkVisibility()));
        const n = options.indexOf(el);
        options[(n + ((e as KeyboardEvent).shiftKey ? -1 : 1) + options.length) % options.length]?.focus();
      } else if (control || (allowedInput && key !== "Escape")) return;
      else if (focused && !cue.observe && key !== "Escape") {
        if (cue.next && el.closest('[role="tab"]') && (e.type === "mousedown" || key.startsWith("Arrow"))) {
          // Radix changes tabs on mouse-down. Defer this to the guided click.
        } else if (cue.next && !cue.field && (e.type === "click" || (el.closest('[role="tab"]') && ["Enter", " "].includes(key)))) {
          const link = el.closest("a");
          go(cue.next, cue.route ?? link?.getAttribute("href") ?? undefined);
          if (!link && !cue.route) return;
        } else return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    const events = ["pointerdown", "mousedown", "click", "auxclick", "dblclick", "contextmenu", "keydown", "focusin"];
    events.forEach(name => window.addEventListener(name, fence, true));
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
      events.forEach(name => window.removeEventListener(name, fence, true));
    };
  }, [cue, go, step]);

  function example() {
    const field = target.current as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, cue.example);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }

  return createPortal(<div ref={layer} className="guide-layer">
    {available && <div className="guide-ring" ref={ring} />}
    {invite && <div className="guide-veil">
      <section role="dialog" aria-modal="true" className="guide-invite">
        <h2>{cue.title}</h2>
        {cue.hint && <p>{cue.hint}</p>}
        <div className="guide-choices">
          <button className="btn btn-primary" onClick={() => go("volumes")}>开始引导</button>
          <button className="btn btn-ghost" onClick={finish}>跳过引导</button>
        </div>
      </section>
    </div>}
    {missing && <div className="guide-hint">
      {step === "roster" ? <>此卷暂无可选刻印。<button onClick={() => go("volume", "/scenarios")}>另选一卷</button></>
        : <>暂未找到下一步。<button onClick={() => location.reload()}>重新载入</button></>}
    </div>}
    {cue.lines && speechReady && <Speech cue={cue} />}
    {(available || step === "battle") && (cue.hint || cue.field || cue.observe || cue.back || cue.example) && <div key={String(available)} className={available ? "guide-hint is-anchored" : "guide-hint"} ref={hint}>
      {cue.hint && <span>{cue.hint}</span>}
      {cue.back && <button onClick={() => go(cue.back!)}>上一步</button>}
      {cue.example && <button onClick={example}>填入范例</button>}
      {(cue.field || cue.observe) && <button disabled={!valid} onClick={() => step === "publish" ? finish() : go(cue.next!)}>{step === "publish" ? "完成引导" : "下一步"}</button>}
    </div>}
    {!invite && <div className="guide-tools">
      {offline && <button onClick={retry}>进度待同步 · 重试</button>}
      <button onClick={finish}>{replay ? "退出重温" : "退出引导"}</button>
    </div>}
  </div>, document.body);
}
