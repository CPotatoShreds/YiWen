import type { Page } from "@playwright/test";

// 只供浏览器验收的样本，不进入应用或产品数据。
export const scenario = {
  id: "vol-1", slug: "night-ferry", name: "夜渡听潮", subtitle: "一灯照水，一苇过江",
  introduction: "暮色四合，渡口的末班船正要离岸。你须在第三声钟响之前，把一封未署名的信送到江心。",
  background: "雨停了，石阶尚湿。老船夫把灯笼往船头移了移，说今夜的潮声与往日不同。桥上有人撑着一柄旧伞，正等你走近。",
  rules: ["双方不得离开渡口与江面。", "渡船与信件不可损毁。"],
  victory_condition: "在第三声钟响之前，将信交给江心渡船上的船夫。",
  judgement_rules: ["必须由挑战者亲手交信。"], status: "published", created_by: 1,
};
export const ability = { id: "art-1", name: "借风", effect: "借一阵风，送一件轻物越过十步。", detail: "必须先屏息三息，落地后失去方向感一刻。", understanding_pending: false, understanding_failure_reason: null };
export const ability2 = { id: "art-2", name: "听潮", effect: "自潮声中辨出一处水纹异动。", detail: "只在水边有效。", understanding_pending: false, understanding_failure_reason: null };
export const character = { id: "person-1", name: "沈听澜", bio: "在江边长大的送信人。记得每一处渡口，却总是忘记带伞。", ability_ids: [ability.id], owner_id: 1 };
export const roster = { id: "roster-1", name: "桥上旧伞", character_name: "撑伞客", character_bio: "一柄旧伞，半卷潮声。只说自己在等一位故人。", owner_name: "江边客", ability_count: 2, challenge_count: 4, challenger_win_rate: .5, first_victory_avg_challenges: 2 };
export const history = { id: "run-1", status: "won", won: true, created_at: "2026-11-12T09:00:00Z", challenger_character_name: character.name, challenger_character_id: character.id, strategy: "先问渡船何时开，再借风送信。" };
export const context = {
  scenario, roster, viewer_role: "challenger",
  my_progress: { attempts: 1, guess_credits: 1, needs_refresh: false, job: null, cracked_cards: [{ index: 1, cracked: false }, { index: 2, cracked: false }], guess_rounds: [] },
  my_challenges: [history],
};
export const challenge = {
  id: history.id, roster_id: roster.id, status: "won", won: true, scenario, roster,
  challenger: { character_id: character.id, character_name: character.name }, viewer_role: "challenger",
  god_unlocked: false, derived: { achieved: true, reason: "信已在第三声钟前交到船夫手中。" },
  messages: [{ role: "views", challenger_text: "我踏过湿漉漉的石阶，远处传来第一声钟。\n撑伞的人没有回头，只把伞沿压低了一寸。风从伞下穿过，却在我面前忽然停了。\n我屏住呼吸，等那阵风重新走来。船上的灯轻轻一晃，信已稳稳落进船夫掌中。" }],
  guess_rounds: [], guess_cards: [{ index: 1, cracked: false }, { index: 2, cracked: false }], guess_credits: 1,
  guess_in_flight: false, verify_in_flight: false,
};
export const guessState = {
  id: history.id, roster_id: roster.id, status: "won",
  guess_rounds: [], guess_cards: [{ index: 1, cracked: false }, { index: 2, cracked: false }],
  guess_credits: 1, guess_in_flight: false, verify_in_flight: false,
};
export const level = { id: "level-1", number: 1, name: "山道遇匪", subtitle: "第一关 · 试场", introduction: "山道蜿蜒，商旅在此遇匪。", status: "published", available: true, passed: false };
export const levelContext = {
  scenario: { ...scenario, id: "vol-level", slug: "shan-dao-yu-fei", name: "山道遇匪", subtitle: "第一关 · 试场", level_number: 1 },
  roster: { character_name: "撑伞客", character_bio: roster.character_bio, owner_name: "江户", ability_count: 2, challenger_win_rate: null },
  viewer_role: "challenger", passed: false,
  my_progress: context.my_progress,
  my_challenges: [history],
};

export async function mockGame(page: Page, options: { empty?: boolean; failedVolumes?: boolean; reading?: boolean; onboarded?: boolean; admin?: boolean } = {}) {
  let characters = options.empty ? [] : [character];
  let abilities = options.empty ? [] : [ability, ability2];
  let profiles: unknown[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, "");
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path === "/auth/me") return json({ id: 1, username: "枕溪", is_admin: !!options.admin, onboarding_status: options.onboarded === false ? "pending" : "done" });
    if (path === "/auth/login" && req.method() === "POST") return json({ ok: true });
    if (path === "/auth/me/onboarding" && req.method() === "POST") {
      const action = (req.postDataJSON() as { action?: string })?.action;
      return json({ id: 1, username: "枕溪", is_admin: false, onboarding_status: action === "finish" ? "done" : "started" });
    }
    if (path === "/scenarios" && options.failedVolumes) return json({ detail: "卷架暂不可用" }, 503);
    if (path === "/creator/characters" && req.method() === "POST") {
      const body = req.postDataJSON() as { name: string; bio?: string; ability_ids?: string[] };
      const created = { id: "new-person", owner_id: 1, name: body.name, bio: body.bio ?? "", ability_ids: body.ability_ids ?? [] };
      characters = [...characters, created];
      return json(created, 201);
    }
    if (path === "/creator/abilities" && req.method() === "POST") {
      const body = req.postDataJSON() as { name: string; effect: string; detail?: string };
      const created = { id: "new-art", owner_id: 1, name: body.name, effect: body.effect, detail: body.detail ?? "", understanding_pending: false, understanding_failure_reason: null };
      abilities = [...abilities, created];
      return json(created, 201);
    }
    if (path.startsWith("/creator/characters/")) {
      const id = path.split("/").at(-1);
      if (req.method() === "DELETE") { characters = characters.filter((c) => c.id !== id); return route.fulfill({ status: 204 }); }
      if (req.method() === "PUT") {
        const body = req.postDataJSON() as Partial<typeof character>;
        const updated = { ...characters.find((c) => c.id === id), ...body };
        characters = characters.map((c) => c.id === id ? updated : c);
        return json(updated);
      }
      const found = characters.find((c) => c.id === id);
      return found ? json({ ...found, abilities: abilities.filter((a) => found.ability_ids.includes(a.id)) }) : json({ detail: "未找到奇人" }, 404);
    }
    if (path.startsWith("/creator/abilities/")) {
      const id = path.split("/").at(-1);
      if (req.method() === "DELETE") { abilities = abilities.filter((a) => a.id !== id); return route.fulfill({ status: 204 }); }
      if (req.method() === "PUT") {
        const body = req.postDataJSON() as Partial<typeof ability>;
        const updated = { ...abilities.find((a) => a.id === id), ...body };
        abilities = abilities.map((a) => a.id === id ? updated : a);
        return json(updated);
      }
      const found = abilities.find((a) => a.id === id);
      return found ? json(found) : json({ detail: "未找到奇术" }, 404);
    }
    if (path === "/llm-profiles" && req.method() === "POST") {
      const body = req.postDataJSON() as { label: string; provider: string; model: string; api_key: string };
      const created = { id: 1, label: body.label, provider: body.provider, base_url: "https://example.test", model: body.model, is_active: true, created_at: "2026-11-12T09:00:00Z" };
      profiles = [created];
      return json(created, 201);
    }
    if (path === "/scenario-challenges/run-1" && req.method() === "GET") {
      if (options.reading) {
        return json({
          ...challenge, viewer_role: "both", god_unlocked: true,
          messages: [{ ...challenge.messages[0], guardian_text: "我收起伞，目送那封信穿过江风。", omniscient: "送信人在钟响之前借风渡江，将信交付。" }],
        });
      }
      return json({ ...challenge, ...guessState });
    }
    if (path.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: 'data: {"type":"done","status":"won"}\n\n' });
    const routes: Record<string, unknown> = {
      "/scenarios": [scenario],
      [`/scenarios/${scenario.slug}`]: scenario,
      [`/scenarios/${scenario.slug}/rosters`]: [roster],
      [`/scenarios/${scenario.slug}/rosters/${roster.id}`]: options.reading
        ? { ...context, viewer_role: "both", my_challenges: [{ ...history, status: "resolving" }] }
        : context,
      "/levels": [level],
      [`/levels/${level.id}`]: levelContext,
      "/creator/characters": characters,
      "/creator/abilities": abilities,
      "/llm-profiles": profiles,
      "/admin/levels": [{ ...level, status: "draft" }],
      [`/admin/levels/${level.id}`]: {
        ...scenario, name: level.name, subtitle: level.subtitle, character_name: roster.character_name,
        character_bio: roster.character_bio, guidance: "", abilities: [{ name: ability.name, effect: ability.effect, detail: ability.detail }],
      },
      "/llm/providers": [{ id: "deepseek", name: "DeepSeek", models: [{ id: "deepseek-chat" }] }],
      "/llm/credits": { points: 30, available: 30, preference: "personal", checked_in: false },
      "/llm/usage": [],
    };
    if (path in routes) return json(routes[path]);
    return json({ detail: `Unmocked endpoint: ${path}` }, 404);
  });
}
