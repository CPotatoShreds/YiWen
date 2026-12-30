import { useGuide } from "../guide/context";
import { presets } from "../guide/script";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ApiError, api, request } from "../api";
import { useApiQuery } from "../useApiQuery";
import { useConfirm } from "../useConfirm";
import { useInkFailure } from "../useInkFailure";
import { BookIcon, ChevronRightIcon, PencilIcon, PlusIcon, TrashIcon, XIcon } from "../components/icons";
import { SealStamp } from "../components/Ornaments";
import PageShell from "../components/PageShell";
import { returnTo } from "../nav";
import "./Yiwenlu.css";

type Kind = "character" | "ability";
type Ability = {
  id: string; name: string; effect: string; detail: string;
  understanding_pending?: boolean; understanding_failure_reason?: string | null;
};
type Character = { id: string; name: string; bio: string; ability_ids: string[] };
type CharacterDetail = Character & { abilities: Ability[] };

/** 一位奇人可装配的奇术上限，与后端约束一致。装配是无序集合，顺序只作展示。 */
const SLOTS = 4;
const LABEL: Record<Kind, string> = { character: "奇人", ability: "奇术" };
const SEGMENT: Record<Kind, string> = { character: "characters", ability: "abilities" };
const LIMIT = { name: { character: 30, ability: 10 }, bio: 500, effect: 50, detail: 500 };

const EMPTY_ABILITIES: Ability[] = [];
const EMPTY_CHARACTERS: Character[] = [];
const BLANK = { name: "", bio: "", effect: "", detail: "", ability_ids: [] as string[] };
type Form = typeof BLANK;

const pathOf = (kind: Kind, id?: string | null) => (id ? `/yiwenlu/${SEGMENT[kind]}/${id}` : `/yiwenlu?p=${kind}`);
const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 异闻录工作台：左栏名册（奇人篇 / 奇术篇），右栏同一张卷面查看与编辑。
 * 奇人和奇术可互相跳转，奇术详情列出装配它的奇人。
 */
export default function Yiwenlu({ kind: routeKind }: { kind?: Kind }) {
  const confirm = useConfirm();
  const { id: urlId } = useParams();
  const route = useNavigate();
  const { state } = useLocation();
  const draftReturn = state?.draft ? returnTo(state) : null;
  const [params] = useSearchParams();
  const level = params.get("level");
  const navigate = (url: string) => route(level
    ? url + (url.includes("?") ? "&" : "?") + new URLSearchParams({ level })
    : url, { state });

  const guide = useGuide();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState(false);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState<Form>(BLANK);
  const activeRef = useRef<HTMLButtonElement>(null);

  const paramKind = params.get("p") === "ability" ? "ability" : params.get("p") === "character" ? "character" : null;
  const kind: Kind = routeKind ?? paramKind ?? "character";

  const abilitiesQuery = useApiQuery<Ability[]>("/creator/abilities");
  const charactersQuery = useApiQuery<Character[]>("/creator/characters");
  const abilities = abilitiesQuery.data ?? EMPTY_ABILITIES;
  const characters = charactersQuery.data ?? EMPTY_CHARACTERS;
  const ready = !abilitiesQuery.isPending && !charactersQuery.isPending;

  /* ---------- 选中项：URL 是唯一事实来源 ---------- */
  const list = kind === "character" ? characters : abilities;
  const fromUrl = routeKind === kind && urlId && list.some((item) => item.id === urlId) ? urlId : null;
  const selectedId = fromUrl ?? list[0]?.id ?? null;
  const current = selectedId ? list.find((item) => item.id === selectedId) ?? null : null;
  const currentCharacter = kind === "character" ? (current as Character | null) : null;
  const listAbility = kind === "ability" && selectedId ? list.find((item) => item.id === selectedId) as Ability | undefined : undefined;

  const abilityDetailQuery = useQuery<Ability>({
    queryKey: ["api", `/creator/abilities/${selectedId}`],
    queryFn: ({ signal }) => request<Ability>(`/creator/abilities/${selectedId}`, { signal }),
    enabled: kind === "ability" && !!selectedId,
    refetchInterval: (query) => query.state.data?.understanding_pending ? 2000 : false,
  });
  const currentAbility = kind === "ability"
    ? (abilityDetailQuery.data?.id === selectedId ? abilityDetailQuery.data : listAbility ?? null)
    : null;

  // 奇人的装配列表用详情接口（顺序与后端 position 一致）；详情未到时退回名册里的 id 映射
  const detailQuery = useApiQuery<CharacterDetail>(`/creator/characters/${selectedId}`, kind === "character" && !!selectedId);
  const detail = detailQuery.data ?? null;

  const equipped = useMemo<Ability[]>(() => {
    if (!currentCharacter) return [];
    if (detail && detail.id === currentCharacter.id) return detail.abilities;
    return currentCharacter.ability_ids.flatMap((id) => abilities.filter((item) => item.id === id));
  }, [currentCharacter, detail, abilities]);

  /** 删除奇术会同时解除装配，确认前列出受影响的奇人。 */
  const inkFailure = useInkFailure(currentAbility?.understanding_failure_reason === "insufficient_points");
  const carriers = currentAbility
    ? characters.filter((item) => item.ability_ids.includes(currentAbility.id))
    : [];

  // 名册在窄屏折成横向条：当前项保持在可见区，免得「我在看谁」丢失
  useEffect(() => { activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [selectedId, kind, list.length]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 1650);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const sheet = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const effectField = useRef<HTMLTextAreaElement>(null);
  const previous = useRef({ kind, selectedId, editing, isNew });
  const [invalid, setInvalid] = useState<"name" | "effect" | null>(null);

  useLayoutEffect(() => {
    if (busy || !invalid) return;
    const field = invalid === "name" ? nameField : effectField;
    field.current?.focus();
  }, [busy, invalid]);

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { kind, selectedId, editing, isNew };
    const node = sheet.current;
    if (!node) return;
    node.scrollTop = 0;
    setInvalid(null);
    if (editing) nameField.current?.focus();
    else if (old.editing && old.kind === kind && old.selectedId === selectedId) {
      const target = old.isNew ? ".codex__create button" : ".codex__actions button";
      node.closest(".codex__body")?.querySelector<HTMLButtonElement>(target)?.focus();
    } else if (old.kind !== kind && document.activeElement === document.body) {
      node.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    }
    if (!old.selectedId || reduceMotion()) return;
    const chapter = old.kind !== kind;
    const offset = chapter ? (kind === "ability" ? 14 : -14) : 0;
    const animated = Array.from(node.querySelectorAll<HTMLElement>(".codex__head,.codex__view,.codex__edit"));
    const roster = activeRef.current?.parentElement;
    if (chapter && roster) animated.push(roster);
    const motions = animated.map((el) => el.animate([
      { opacity: 0.28, transform: `translateX(${offset}px)` },
      { opacity: 1, transform: "none" },
    ], { duration: chapter ? 185 : 145, easing: "cubic-bezier(.23,.6,.45,1)" }));
    return () => motions.forEach((animation) => animation.cancel());
  }, [kind, selectedId, editing, isNew]);

  // 短文用自然高度。长文按整行内滚，余量不足两行时改由卷面滚动。
  useLayoutEffect(() => {
    const view = sheet.current?.querySelector<HTMLElement>(".codex__view");
    const paragraph = view?.querySelector<HTMLElement>(".codex__bio, .codex__detail");
    const links = view?.lastElementChild;
    if (!view || !paragraph || !links) return;
    view.scrollTop = paragraph.scrollTop = 0;
    const fit = () => {
      const available = view.getBoundingClientRect().bottom - links.getBoundingClientRect().bottom
        - view.scrollTop + paragraph.getBoundingClientRect().height;
      const lines = Math.floor((available + 0.5) / parseFloat(getComputedStyle(paragraph).lineHeight));
      paragraph.style.setProperty("--reading-limit", lines >= 2 ? lines + "lh" : "none");
      if (paragraph.scrollHeight > paragraph.clientHeight + 1) {
        paragraph.tabIndex = 0;
        paragraph.setAttribute("role", "region");
        paragraph.setAttribute("aria-label", kind === "character" ? "奇人介绍" : "奇术详述");
      } else {
        paragraph.removeAttribute("tabindex");
        paragraph.removeAttribute("role");
        paragraph.removeAttribute("aria-label");
      }
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(view);
    resize.observe(links);
    if (view.firstElementChild) resize.observe(view.firstElementChild);
    return () => resize.disconnect();
  }, [kind, selectedId, editing, currentCharacter?.bio, currentAbility?.detail]);

  /* ---------- 编辑 ---------- */
  const dirty = editing && (isNew
    ? form.name.trim() !== "" || form.bio.trim() !== "" || form.effect.trim() !== "" || form.detail.trim() !== "" || form.ability_ids.length > 0
    : current !== null && (form.name !== current.name
      || (kind === "character" && (form.bio !== currentCharacter?.bio || form.ability_ids.join(",") !== (currentCharacter?.ability_ids ?? []).join(",")))
      || (kind === "ability" && (form.effect !== currentAbility?.effect || form.detail !== currentAbility?.detail))));

  const patch = (next: Partial<Form>) => {
    if (!invalid || invalid in next) { setInvalid(null); setError(""); }
    setForm((prev) => ({ ...prev, ...next }));
  };

  const guarded = async (action: () => void) => {
    if (editing && dirty && !(await confirm("放弃未保存的修改？"))) return;
    setEditing(false);
    setIsNew(false);
    setError("");
    setNotice("");
    action();
  };

  const enterEdit = useCallback(() => {
    if (!current) return;
    setError("");
    setNotice("");
    setForm({
      name: current.name,
      bio: currentCharacter?.bio ?? "",
      effect: currentAbility?.effect ?? "",
      detail: currentAbility?.detail ?? "",
      ability_ids: currentCharacter ? [...currentCharacter.ability_ids] : [],
    });
    setIsNew(false);
    setEditing(true);
  }, [current, currentCharacter, currentAbility]);

  const enterCreate = async (target: Kind = kind) => {
    if (editing && dirty && !(await confirm("放弃未保存的修改？"))) return;
    setInvalid(null);
    setError("");
    setNotice("");
    setForm({ ...BLANK });
    setIsNew(true);
    setEditing(true);
    if (target !== kind) navigate(`/yiwenlu?p=${target}`);
  };

  // Re-open an unfinished page after refresh. A persisted asset wins over a draft.
  const writingHero = ["hero", "saveHero"].includes(guide.step);
  const writingArt = ["art", "saveArt"].includes(guide.step);
  useEffect(() => {
    if (!ready || busy || editing) return;
    if ((writingHero && kind === "character") || (writingArt && kind === "ability")) {
      if (current) {
        guide.go(writingHero ? "arts" : "heroes", pathOf(kind, current.id));
        return;
      }
      const stored = guide.draft(kind);
      setForm(stored ? JSON.parse(stored) : { ...BLANK });
      setIsNew(true);
      setEditing(true);
    }
    if ((guide.step === "equip" || guide.step === "saveGear") && currentCharacter && abilities.length) {
      if (currentCharacter.ability_ids.includes(abilities[0].id)) guide.go("home");
      else {
        enterEdit();
        if (guide.step === "saveGear") setForm(prev => ({ ...prev, ability_ids: [abilities[0].id] }));
      }
    }
  }, [ready, busy, editing, kind, current, guide, abilities, writingHero, writingArt, currentCharacter, enterEdit]);

  useEffect(() => {
    if (!editing || !isNew || (!writingHero && !writingArt)) return;
    guide.save(kind, JSON.stringify(form));
  }, [form, editing, isNew, kind, writingHero, writingArt, guide]);

  useEffect(() => {
    if (guide.pair == null || !editing) return;
    const p = presets[guide.pair];
    if (guide.step === "saveHero") setForm(old => old.name ? old : { ...old, name: p.name, bio: p.bio });
    if (guide.step === "saveArt") setForm(old => old.name ? old : { ...old, name: p.art, effect: p.effect, detail: p.detail });
  }, [guide.step, guide.pair, editing]);

  const cancelEdit = async () => {
    if (dirty && !(await confirm("放弃未保存的修改？"))) return;
    setEditing(false);
    setIsNew(false);
    setError("");
  };

  const go = (target: Kind, id: string) => {
    void guarded(() => {
      if (target === kind && id === selectedId) return;
      navigate(pathOf(target, id));
    });
  };

  const switchKind = (target: Kind) => {
    if (target !== kind) void guarded(() => navigate("/yiwenlu?p=" + target));
  };

  const toggleAbility = (id: string, button: HTMLButtonElement) => {
    const list = button.closest(".codex__pick,.codex__slots");
    const selector = button.classList.contains("codex__pick-item") ? ".codex__pick-item" : ".codex__slot-remove";
    const index = Array.from(list?.querySelectorAll(selector) ?? []).indexOf(button);
    const keyboard = button.matches(":focus-visible");
    setForm((prev) => (
      prev.ability_ids.includes(id)
        ? { ...prev, ability_ids: prev.ability_ids.filter((item) => item !== id) }
        : prev.ability_ids.length >= SLOTS ? prev : { ...prev, ability_ids: [...prev.ability_ids, id] }
    ));
    requestAnimationFrame(() => {
      const options = list?.querySelectorAll<HTMLButtonElement>(selector + ":enabled");
      const moved = sheet.current?.querySelector<HTMLButtonElement>('[data-ability="' + id + '"]');
      if (keyboard) (options?.[index] ?? options?.[index - 1] ?? moved)?.focus();
      if (moved && !reduceMotion()) {
        const row = moved.closest(".codex__slot") ?? moved;
        row.animate([{ backgroundColor: "#e7baa1" }, {}], { duration: 180 });
      }
    });
  };

  const save = async () => {
    if (!form.name.trim()) {
      setInvalid("name");
      setError(`先给${LABEL[kind]}起个名字。`);
      return;
    }
    if (kind === "ability" && !form.effect.trim()) {
      setInvalid("effect");
      setError("请写下这门奇术的效果。");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    const body = kind === "character"
      ? { name: form.name, bio: form.bio, ability_ids: form.ability_ids }
      : { name: form.name, effect: form.effect, detail: form.detail };
    try {
      const saved = await api<{ id: string }>(
        isNew ? `/creator/${SEGMENT[kind]}` : `/creator/${SEGMENT[kind]}/${selectedId}`,
        { method: isNew ? "POST" : "PUT", body: JSON.stringify(body) },
      );
      setEditing(false);
      setIsNew(false);
      setNotice(isNew ? `已收录${LABEL[kind]}` : "已保存");
      if (guide.active) {
        guide.go(isNew ? kind === "character" ? "arts" : "heroes" : "home", pathOf(kind, saved.id));
      } else if (isNew || saved.id !== selectedId) navigate(pathOf(kind, saved.id));
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) setInvalid("name");
      setError(cause instanceof ApiError && cause.status === 409 ? "名称已存在，请换一个名称。" : cause instanceof Error ? cause.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!current) return;
    const prompt = kind === "ability" && carriers.length
      ? `删除「${current.name}」？\n\n已有 ${carriers.length} 位奇人装配了这门奇术（${carriers.slice(0, 3).map((item) => item.name).join("、")}${carriers.length > 3 ? " 等" : ""}）。删除后将一并解除装配。`
      : kind === "ability"
        ? `确认删除「${current.name}」？还没有奇人装配它。`
        : `确认删除「${current.name}」？\n\n删除后不能再拿他去刻印奇人、发起新对局；已刻下的刻印不受影响。`;
    if (!(await confirm(prompt))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/creator/${SEGMENT[kind]}/${current.id}`, { method: "DELETE" });
      setEditing(false);
      setIsNew(false);
      setNotice(`已删除${LABEL[kind]}`);
      navigate(`/yiwenlu?p=${kind}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除失败");
    } finally {
      setBusy(false);
    }
  };

  if (!ready) return <div className="skeleton" style={{ height: 360 }} role="status" aria-label="载入中" />;
  if (abilitiesQuery.isError || charactersQuery.isError) return <div className="ds-state" role="alert"><p>{abilitiesQuery.error?.message || charactersQuery.error?.message}</p><button className="btn" onClick={() => { void abilitiesQuery.refetch(); void charactersQuery.refetch(); }}>重试</button></div>;

  const sealChar = (editing ? form.name : current?.name ?? "").slice(0, 1) || (kind === "character" ? "奇" : "术");
  const nameMax = LIMIT.name[kind];
  const emptySlots = Math.max(0, SLOTS - form.ability_ids.length);

  return (
    <PageShell
      width="wide"
      title="异闻录"
      icon={<BookIcon size={19} />}
      back={draftReturn ? { onClick: () => void guarded(() => route(draftReturn, { state: state.draft })), label: "返回起笔" }
        : level && guide.step === "fighterReturn" ? { to: "/levels/" + level + "?pair=34", label: "返回起笔" }
        : level ? { onClick: () => void guarded(() => route(`/levels/${level}`)), label: "返回篇目" } : { to: "/home", label: "返回首页" }}
    >
      <Tabs.Root value={kind} onValueChange={(value) => switchKind(value as Kind)} activationMode="manual">
      <div className="codex__body" onClickCapture={event => {
        const button = (event.target as Element).closest("button:enabled");
        if (button && !button.matches(".codex__carrier") && !reduceMotion()) {
          button.animate([{ filter: "brightness(.83) saturate(1.15)" }, { filter: "none" }], { duration: 115 });
        }
      }} onKeyDown={event => {
        if (event.key === "Escape" && editing && !busy && !event.nativeEvent.isComposing) {
          event.preventDefault();
          void cancelEdit();
        }
      }}>
        {/* ---------- 左：名册 ---------- */}
        <aside className="codex__rail">
          <Tabs.List className="codex__tabs" aria-label="异闻录篇章">
            {(["character", "ability"] as Kind[]).map((tab) => (
              <Tabs.Trigger
                key={tab}
                value={tab}
                disabled={busy}
                className={`codex__tab${kind === tab ? " is-active" : ""}`}
              >
                {tab === "character" ? "奇人篇" : "奇术篇"}
                <span>{tab === "character" ? characters.length : abilities.length}</span>
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <div className="codex__create">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => enterCreate()}>
              <PlusIcon size={14} /> 新建{LABEL[kind]}
            </button>
          </div>
          <Tabs.Content value={kind} className="codex__list">
            {kind === "character" ? (
              characters.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  ref={entry.id === selectedId ? activeRef : undefined}
                  className={`codex__item${entry.id === selectedId ? " is-active" : ""}`}
                  aria-current={entry.id === selectedId ? "true" : undefined}
                  disabled={busy} onClick={() => go("character", entry.id)}
                >
                  <SealStamp char={entry.name.slice(0, 1) || "奇"} size={22} className="codex__item-seal" />
                  <span className="codex__item-body">
                    <span className="codex__item-name">{entry.name}</span>
                    <span className="codex__item-meta">{entry.bio.trim().replace(/\s+/g, " ") || "暂无介绍"}</span>
                  </span>
                </button>
              ))
            ) : (
              abilities.map((entry) => (
                <button
                  type="button"
                  key={entry.id}
                  ref={entry.id === selectedId ? activeRef : undefined}
                  className={`codex__item${entry.id === selectedId ? " is-active" : ""}`}
                  aria-current={entry.id === selectedId ? "true" : undefined}
                  disabled={busy} onClick={() => go("ability", entry.id)}
                >
                  <SealStamp char={entry.name.slice(0, 1) || "术"} size={22} className="codex__item-seal" />
                  <span className="codex__item-body">
                    <span className="codex__item-name">{entry.name}</span>
                    <span className="codex__item-meta">{entry.effect || "尚未写下效果"}</span>
                  </span>
                </button>
              ))
            )}
          </Tabs.Content>
        </aside>

        {/* ---------- 右：查看 / 编辑一体 ---------- */}
        <div className="codex__main">
          <article ref={sheet} aria-busy={busy} className="codex__sheet">
            {!editing && (error || notice) && (
              <p className={error ? "err" : "codex__notice"} role={error ? "alert" : "status"}>{error || notice}</p>
            )}

            {!editing && !current ? (
              <div className="codex__blank">
                <h3>{kind === "character" ? "奇人篇尚空" : "奇术篇尚空"}</h3>
              </div>
            ) : (
              <>
                <div className="codex__head">
                  <SealStamp char={sealChar} size={46} className="codex__seal" />
                  <div className="codex__identity">
                    {editing ? (
                      <input
                        ref={nameField}
                        required
                        aria-invalid={invalid === "name"}
                        aria-describedby={invalid === "name" ? "entry-error" : undefined}
                        className="input codex__name-input"
                        maxLength={nameMax}
                        disabled={busy}
                        value={form.name}
                        placeholder={`${LABEL[kind]}名号`}
                        aria-label="名字"
                        onChange={(event) => patch({ name: event.target.value })}
                      />
                    ) : (
                      <h2 tabIndex={-1} aria-live="polite">{current?.name}</h2>
                    )}
                  </div>
                  {!editing && current && (
                    <div className="codex__actions">
                      <button
                        className="btn btn-ghost btn-icon"
                        title="编辑"
                        aria-label={`编辑 ${current.name}`}
                        disabled={busy}
                        onClick={enterEdit}
                      >
                        <PencilIcon size={15} />
                      </button>
                    </div>
                  )}
                </div>

                {currentAbility?.understanding_failure_reason && !editing && (
                  <p className="err" role="status">
                    奇术理解未完成。{inkFailure || (currentAbility.understanding_failure_reason === "budget_exhausted"
                      ? "平台日额度已耗尽"
                      : "平台额度正在核销，请稍后再试。")}
                  </p>
                )}
                {editing ? (
                  <div className="codex__edit">
                    {kind === "character" ? (
                      <label className="field">
                        <span>介绍<small>{form.bio.length}/{LIMIT.bio}</small></span>
                        <textarea
                          className="textarea"
                          rows={3}
                          maxLength={LIMIT.bio}
                          disabled={busy}
                          value={form.bio}
                          placeholder="他是谁，从哪来，怕什么。"
                          onChange={(event) => patch({ bio: event.target.value })}
                        />
                      </label>
                    ) : (
                      <>
                        <label className="field">
                          <span>效果<small>{form.effect.length}/{LIMIT.effect}</small></span>
                          <textarea
                            className="textarea"
                            rows={2}
                            ref={effectField}
                            required
                            aria-invalid={invalid === "effect"}
                            aria-describedby={invalid === "effect" ? "entry-error" : undefined}
                            maxLength={LIMIT.effect}
                            disabled={busy}
                            value={form.effect}
                            placeholder="一句话说清它做什么。"
                            onChange={(event) => patch({ effect: event.target.value })}
                          />
                        </label>
                        <label className="field">
                          <span>详述<small>{form.detail.length}/{LIMIT.detail}</small></span>
                          <textarea
                            className="textarea"
                            rows={6}
                            maxLength={LIMIT.detail}
                            disabled={busy}
                            value={form.detail}
                            placeholder="它怎么使，有什么代价或破绽。"
                            onChange={(event) => patch({ detail: event.target.value })}
                          />
                        </label>
                      </>
                    )}

                    {kind === "character" && (
                      <div className="codex__section">
                        <div className="codex__section-head">
                          <h3>装配奇术</h3>
                          <span className="codex__count" aria-live="polite">{form.ability_ids.length}/{SLOTS}</span>
                        </div>
                        <div className="codex__slots">
                          {form.ability_ids.map((id) => {
                            const ability = abilities.find((item) => item.id === id);
                            return (
                              <div className="codex__slot" key={id} title={ability?.effect}>
                                <span className="codex__slot-body">
                                  <b>{ability?.name ?? "已删除奇术"}</b>
                                  {ability && <small>{ability.effect}</small>}
                                </span>
                                <button
                                  type="button"
                                  className="codex__slot-remove"
                                  title="摘下"
                                  aria-label={`摘下 ${ability?.name ?? "奇术"}`}
                                  disabled={busy}
                                  data-ability={id} onClick={event => toggleAbility(id, event.currentTarget)}
                                >
                                  <XIcon size={13} />
                                </button>
                              </div>
                            );
                          })}
                          {Array.from({ length: emptySlots }).map((_, index) => (
                            <span className="codex__slot is-empty" key={`empty-${index}`}>空位</span>
                          ))}
                        </div>
                        <p className="codex__pick-hint" aria-live="polite">
                          可选奇术 <small>{form.ability_ids.length >= SLOTS ? "已满，摘下后可换" : "点击装配"}</small>
                        </p>
                        <div className="codex__pick">
                          {abilities.filter((item) => !form.ability_ids.includes(item.id)).map((item) => (
                            <button
                              type="button"
                              key={item.id}
                              className="codex__pick-item"
                              disabled={busy || form.ability_ids.length >= SLOTS}
                              title={item.effect} data-ability={item.id} onClick={event => toggleAbility(item.id, event.currentTarget)}
                            >
                              <span className="codex__slot-body">
                                <b>{item.name}</b>
                                <small>{item.effect}</small>
                              </span>
                              <PlusIcon size={14} />
                            </button>
                          ))}
                          {abilities.length === 0 && <p className="muted">尚未记下奇术，先切到「奇术篇」写一门。</p>}
                        </div>
                      </div>
                    )}

                    <div className="codex__edit-actions">
                      {error && <p id="entry-error" className="err" role="alert">{error}</p>}
                      {!isNew && (
                        <button className="btn btn-danger" disabled={busy} onClick={() => void remove()}>
                          <TrashIcon size={14} /> 删除
                        </button>
                      )}
                      <button className="btn btn-ghost" disabled={busy} onClick={() => void cancelEdit()}>取消</button>
                      <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
                        {busy ? "处理中" : isNew ? "收录" : "保存"}
                      </button>
                    </div>
                  </div>
                ) : kind === "character" && currentCharacter ? (
                  <div className="codex__view">
                    <p className="codex__bio">
                      {currentCharacter.bio.trim() ? currentCharacter.bio : <span className="muted">尚未写下介绍。</span>}
                    </p>
                    <div className="codex__section">
                      <div className="codex__section-head">
                        <h3>装配奇术</h3>
                        <span className="codex__count">{equipped.length}/{SLOTS}</span>
                      </div>
                      <div className="codex__slots">
                        {equipped.map((ability) => (
                          <button
                            type="button"
                            className="codex__slot"
                            key={ability.id}
                            onClick={() => go("ability", ability.id)}
                          >
                            <span className="codex__slot-body">
                              <b>{ability.name}</b>
                              <small>{ability.effect}</small>
                            </span>
                            <ChevronRightIcon size={14} />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="codex__view">
                    <p className="codex__effect">{currentAbility?.effect?.trim() || <span className="muted">尚未写下效果。</span>}</p>
                    <div className="codex__section">
                      <div className="codex__section-head"><h3>详述</h3></div>
                      <p className="codex__detail">
                        {currentAbility?.detail?.trim() ? currentAbility.detail : "暂无"}
                      </p>
                    </div>
                    <div className="codex__section">
                      <div className="codex__section-head">
                        <h3>被下列奇人掌握</h3>
                      </div>
                      {carriers.length ? (
                        <div className="codex__carriers">
                          {carriers.map((entry) => (
                            <button
                              type="button"
                              className="codex__carrier"
                              key={entry.id}
                              onClick={() => go("character", entry.id)}
                            >
                              <SealStamp char={entry.name.slice(0, 1) || "奇"} size={20} />
                              <span>{entry.name}</span>
                              <ChevronRightIcon size={13} />
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="codex__hint">暂无</p>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </article>
        </div>
      </div>
      </Tabs.Root>
    </PageShell>
  );
}
