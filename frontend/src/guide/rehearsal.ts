import { demo, demoUnlock } from "./demo";
import { presets, type Chapter } from "./script";

const scene = {
  id: "forest", name: "林间遇匪", number: 1, available: true, slug: "forest",
  introduction: "只身穿过山林。", background: "山道尽头，蒙面人横刀拦路。小溪绕过脚下的碎石。",
  rules: ["独自应对拦路之人。"], judgement_rules: [], victory_condition: "平安走出山林。",
};
const volumes = [
  { ...scene, id: "ferry", name: "夜渡卷", slug: "ferry", introduction: "一灯过江，谁先上岸？",
    background: "江上只剩一叶渡船，船家不知去向。", victory_condition: "先到对岸。" },
  { ...scene, id: "pass", name: "山行卷", slug: "pass" },
];
const roster = { id: "guard", owner_name: "蓑翁", character_name: "无影客", character_bio: "来去如风。", ability_count: 1, challenge_count: 0 };

// One in-memory book per chapter. Unhandled requests must never fall through to the network.
function session(chapter: Chapter, step?: string) {
  const beforeHero = ["invite", "sail", "boat", "meet", "gift", "book", "createHero", "hero", "saveHero"];
  const beforeArt = [...beforeHero, "arts", "createArt", "art", "saveArt"];
  const equipped = step ? ![...beforeArt, "heroes", "edit", "equip", "saveGear"].includes(step) : chapter !== "createHero";
  const preset = presets[0];
  let hero = (step ? !beforeHero.includes(step) : equipped) ? { id: "hero", name: preset.name, bio: preset.bio, ability_ids: equipped ? ["art"] : [] } : null;
  let art = (step ? !beforeArt.includes(step) : equipped) ? { id: "art", name: preset.art, effect: preset.effect, detail: preset.detail } : null;
  let played = !!step && ["/battle", "feedback", "verify"].some(mark => demo?.path.includes(mark) || step === mark);
  let guess = step === "feedback" ? "他似乎能突然加快动作。" : "";
  const run = { id: "lesson", status: "won", won: true, challenger_character_name: preset.name };
  return (path: string, opts: RequestInit) => {
    const body = JSON.parse(String(opts.body ?? "{}"));
    if (path.startsWith("/creator/characters")) {
      if (opts.body) return hero = { ...body, id: "hero" };
      if (path.endsWith("/hero")) return { ...hero, abilities: hero?.ability_ids.length ? [art] : [] };
      return hero ? [hero] : [];
    }
    if (path.startsWith("/creator/abilities")) {
      if (opts.body) return art = { ...body, id: "art" };
      if (path.endsWith("/art")) return art;
      return art ? [art] : [];
    }
    if (path === "/levels") return [scene];
    if (path === "/scenarios") return volumes;
    if (path.endsWith("/rosters")) return [roster];
    const volume = volumes.find(item => path.startsWith("/scenarios/" + item.slug));
    if (volume && !path.includes("/rosters/")) return volume;
    if (path === "/levels/forest/challenges") {
      played = true;
      return run;
    }
    if (path === "/levels/forest/inquiries") {
      guess = body.text;
      return {};
    }
    if (path === "/scenario-challenges/lesson") return {
      ...run, scenario: scene, roster, roster_id: scene.id, viewer_role: "challenger",
      challenger: { character_name: preset.name, character_id: "hero" },
      messages: [{ role: "views", challenger_text: "刀锋忽近。照溪娘借溪水倒影一闪，那一刀只斩断了水里的月亮。她已越过山口。" }],
    };
    if (path === "/levels/forest" || path.endsWith("/rosters/guard")) return {
      scenario: volume ?? scene, roster, my_challenges: played ? [run] : [],
      my_progress: {
        cracked_cards: [{ index: 1, cracked: false }],
        guess_credits: guess ? 2 : played ? 3 : 0,
        guess_rounds: guess ? [{ id: "answer", status: "complete", text: guess,
          matches: [{ card_index: 1, atom_index: 1, text: guess, verdict: "部分是" }] }] : [],
      },
    };
    throw new Error("重温期间仅可操作示例。");
  };
}

export let rehearse: ReturnType<typeof session> | null = demo ? session("createHero", demo.step) : null;
export const demoMember = demo && {
  id: -2, username: "试笔客", is_admin: false, volumes_unlocked: demoUnlock,
  guide: { step: demo.step, path: demo.path },
};
export function setRehearsal(chapter: Chapter | null) {
  rehearse = chapter ? session(chapter) : null;
}
