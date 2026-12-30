import { test, expect } from "@playwright/test";
import { character, challenge, context, history, level, levelContext, mockGame, roster, scenario } from "./fixtures";

const path = `/scenarios/${scenario.slug}/rosters/${roster.id}`;
const runPath = `**/api/scenario-challenges/${history.id}`;

test("正式路由横渡时等到篇目就绪，减少动态效果时直接返回", async ({ page }) => {
  await mockGame(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/levels", async route => {
    await gate;
    await route.fallback();
  });
  await page.goto("/home");
  await page.getByRole("link", { name: /入世集/ }).click();
  const main = page.locator("#main-content");
  await expect(main).toHaveAttribute("aria-busy", "true");
  await expect(page.locator(".motion-out")).toHaveCount(0);
  await expect(main.getByText("正在翻阅…")).toBeHidden();
  await expect(page.locator(".site-ink")).toBeVisible();
  release();
  await expect(main.locator(".level-row")).toBeVisible();
  await expect(page.locator(".motion-tools")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goBack();
  await expect(main.locator(".home-gate")).toBeVisible();
  await expect(page.locator(".motion-out")).toHaveCount(0);
  await expect(main).not.toHaveAttribute("aria-busy", "true");
});

test("双卡换边时正文只在两种宽度排版，翻页不触发整页横渡", async ({ page }) => {
  await mockGame(page);
  await page.setViewportSize({ width: 1058, height: 889 });
  await page.goto(`/levels/${level.id}`);
  const { widths, moved } = await page.locator(".opponent").evaluate(async sheet => {
    const deck = sheet.closest(".deck")!;
    const start = sheet.getBoundingClientRect().left;
    const sizes = new Set([sheet.clientWidth]);
    let moved = false;
    sheet.querySelector<HTMLButtonElement>(".btn-primary")!.click();
    while (deck.getAttribute("data-pair") === "12") {
      await new Promise(requestAnimationFrame);
    }
    do {
      const x = sheet.getBoundingClientRect().left;
      if (x < start && x > deck.parentElement!.getBoundingClientRect().left + 1) moved = true;
      sizes.add(sheet.clientWidth);
      await new Promise(requestAnimationFrame);
    } while ([...deck.getAnimations(), ...sheet.getAnimations()].some(animation => animation.playState === "running"));
    sizes.add(sheet.clientWidth);
    return { widths: [...sizes], moved };
  });
  expect(moved).toBe(true);
  expect(widths).toHaveLength(2);
  expect(widths[0]).toBeGreaterThan(widths[1]);
  await expect(page.locator(".motion-out, .turn-copy")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "起笔" })).toBeVisible();
});

test("异闻录只在篇签计数，悬停整笔加深", async ({ page }) => {
  await mockGame(page);
  await page.goto("/yiwenlu");
  const create = page.getByRole("button", { name: "新建奇人", exact: true });
  await expect(create).toBeVisible();
  await expect(page.locator(".page-shell__head .muted")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /奇人篇/ })).toContainText("1");
  const ink = () => create.evaluate(el => {
    const style = getComputedStyle(el, "::before");
    return { color: style.backgroundColor, image: style.backgroundImage, mask: style.maskImage };
  });
  const before = await ink();
  expect(before.mask).not.toBe("none");
  await create.hover();
  await expect.poll(async () => (await ink()).color).not.toBe(before.color);
  expect(await ink()).toMatchObject({ image: "none", mask: before.mask });
});

test("小天下集各卷独立，桌面并排、手机分行，整卷可打开", async ({ page }) => {
  await mockGame(page);
  await page.route("**/api/scenarios", route => route.fulfill({ json: [
    { ...scenario, id: "first", slug: "first", name: "封喉卷" },
    scenario,
    { ...scenario, id: "last", slug: "last", name: "江".repeat(30), subtitle: "岸".repeat(60), introduction: "舟".repeat(120) },
  ] }));
  await page.setViewportSize({ width: 1058, height: 889 });
  await page.goto("/scenarios");
  const covers = page.locator(".volume-cover");
  await expect(covers).toHaveCount(3);
  await expect(covers.first()).toHaveAttribute("data-initial", "封");
  await expect(covers.last()).toHaveAttribute("data-initial", "江");
  await expect(covers.locator(".ink-picture")).toHaveCount(0);
  await expect(covers.nth(1).getByRole("heading")).toHaveText(scenario.name);
  const positions = () => covers.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().top));
  for (const width of [1058, 1024]) {
    await page.setViewportSize({ width, height: 889 });
    expect(new Set(await positions()).size).toBe(1);
    await expect(covers.last()).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await positions();
  expect(new Set(mobile).size).toBe(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await covers.nth(1).getByRole("heading").click();
  await expect(page.locator(".volume-scene h1")).toHaveText(scenario.name);
});

for (const width of [1058, 768, 390]) {
  test(`卷页与刻印双卡对齐 · ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 889 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockGame(page);
    await page.goto(`/scenarios/${scenario.slug}`);
    await expect(page.locator(".volume-scene h1")).toHaveText(scenario.name);
    await expect(page.locator(".volume-scene")).toContainText(scenario.subtitle);
    const bounds = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y + window.scrollY, width, height].map(Math.round);
    }));
    const before = await bounds(".volume-spread > section");
    expect(before).toHaveLength(2);
    await page.locator(".scenario-roster-card").first().click();
    await expect.poll(() => bounds(".deck > article:not([inert])")).toEqual(before);
  });
}

test("旧篇目链接打开对应对局的记录", async ({ page }) => {
  await mockGame(page);
  await page.route(runPath, route => route.fulfill({ json: {
    ...challenge, scenario_id: level.id, roster_id: level.id, scenario: { ...scenario, level_number: 1 },
  } }));
  await page.goto(`/scenario-challenges/${history.id}`);
  await expect(page).toHaveURL(`/levels/${level.id}/records?run=${history.id}`);
  await expect(page.getByLabel("对局正文")).toContainText("我踏过湿漉漉的石阶");
});

test("首页三个入口采用半锋直排，保留底景，切到窄屏仍可开卷", async ({ page }) => {
  await mockGame(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/home");
  const gates = page.locator(".home-entry");
  await expect(gates).toHaveCount(3);
  await expect(gates.locator(".ink-picture")).toHaveCount(0);
  await expect(page.locator(".site-ink")).toBeVisible();
  await expect(gates.getByRole("heading")).toHaveText(["入世集", "小天下集", "异闻录"]);
  await expect(gates.locator(".home-entry__ink")).toHaveCount(3);
  await expect(gates.first().locator("h2")).toHaveCSS("writing-mode", "vertical-rl");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const rows = await gates.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
    expect(new Set(rows).size).toBe(width === 390 ? 3 : 1);
    await expect(gates.last()).toBeInViewport({ ratio: 1 });
  }
  await gates.nth(1).click();
  await expect(page.locator(".volume-cover")).toBeVisible();
});

for (const width of [1440, 768, 390]) {
  test(`长记录内滚与空规则 · ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await mockGame(page);
    await page.route(`**/api${path}`, route => route.fulfill({ json: {
      ...context, scenario: { ...scenario, rules: [] },
      my_challenges: Array.from({ length: 18 }, (_, i) => ({ ...history, id: "run-" + (i + 1) })),
    } }));
    await page.goto(path + "?pair=12");
    await expect(page.locator(".scene").getByRole("tabpanel")).toHaveText("无");
    await page.getByRole("button", { name: "查看线索" }).click();
    await page.getByRole("tab", { name: "记录", exact: true }).click();
    const records = page.locator(".journal .records");
    await expect(records.locator("a")).toHaveCount(18);
    expect(await records.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    const start = page.getByRole("button", { name: "起笔" });
    await expect.poll(() => start.evaluate(el => el.getBoundingClientRect().bottom <= el.closest("article")!.getBoundingClientRect().bottom)).toBe(true);
    await start.click();
    await page.getByLabel("策略", { exact: true }).fill("留一手");
    await page.locator(".journal footer").getByRole("button", { name: "返回" }).click();
    await start.click();
    await expect(page.locator("#battle-strategy")).toHaveValue("留一手");
    await page.locator(".journal .records a").first().click();
    await expect(page.getByLabel("对局正文")).toBeVisible();
    if (width === 390) {
      await expect(page.getByLabel("对局名册")).toBeHidden();
      await page.getByRole("button", { name: "返回记录名册" }).click();
    }
    await expect(page.getByLabel("对局名册")).toBeVisible();
  });
}

for (const full of [true, false]) {
  test(full ? "同局重试沿用原对局" : "补写视角保留胜负", async ({ page }) => {
    await mockGame(page);
    let posts = 0;
    let reads = 0;
    await page.route(runPath, route => {
      const pending = posts && ++reads === 1;
      const state = !posts || pending ? full
        ? { status: pending ? "resolving" : "failed", messages: [], won: null }
        : { narration_status: { challenger: pending ? "retrying" : "unavailable" }, messages: [] }
        : {};
      return route.fulfill({ json: { ...challenge, ...state, retryable: !posts } });
    });
    await page.route(runPath + "/retry", route => {
      expect(route.request().method()).toBe("POST");
      posts++;
      return route.fulfill({ status: 202, json: { status: "accepted" } });
    });
    const url = path + (full ? "/battle" : "/records") + "?run=" + history.id;
    await page.goto(url);
    await page.getByRole("button", { name: full ? "同局重试" : "补写缺失视角" }).click();
    await expect(page.locator("main")).toContainText("我踏过湿漉漉的石阶");
    await expect(page).toHaveURL(url);
    expect(posts).toBe(1);
  });
}

test("在平台与个人方案之间切换", async ({ page }) => {
  await mockGame(page);
  await page.route("**/api/llm-profiles", route => route.fulfill({ json: [
    { id: 17, label: "自用", model: "fixture", base_url: "https://example.test", is_active: false },
  ] }));
  const saved: unknown[] = [];
  await page.route("**/api/llm/selection", route => {
    expect(route.request().method()).toBe("PUT");
    saved.push(route.request().postDataJSON().profile_id);
    return route.fulfill({ json: route.request().postDataJSON() });
  });
  await page.goto("/settings");
  const select = page.getByRole("combobox", { name: "模型来源" });
  await select.selectOption("17");
  await expect(page.getByText("使用中", { exact: true })).toBeVisible();
  await select.selectOption("");
  await expect(page.getByText("使用中", { exact: true })).toHaveCount(0);
  expect(saved).toEqual([17, null]);
});

for (const target of [path, `/levels/${level.id}`]) {
  test(`线索换边、复用往期策略与奇人详情返回 · ${target}`, async ({ page }) => {
    await page.setViewportSize({ width: 927, height: 889 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockGame(page);
    const other = { ...character, id: "person-2", name: "另一位奇人" };
    const strategy = "先静观其变，再伺机应对。".repeat(40);
    await page.route("**/api/creator/characters", route => route.fulfill({ json: [character, other] }));
    await page.route(`**/api${target}`, route => route.fulfill({ json: {
      ...(target === path ? context : levelContext),
      my_progress: { ...context.my_progress, cracked_cards: [
        { index: 1, cracked: true, name: "借风", effect: "借一阵风，送一件轻物越过十步。" },
        { index: 2, cracked: false },
      ] },
      my_challenges: [{ ...history, challenger_character_id: other.id, challenger_character_name: other.name, strategy }],
    } }));
    await page.goto(`${target}?pair=23`);
    const journal = page.locator(".journal");
    await expect(journal.getByRole("tab")).toHaveCount(2);
    await expect(journal.locator(".edge-slot")).toHaveCount(0);
    await expect(journal.locator(".records")).toBeHidden();
    const slots = page.locator(".opponent .codex__slot");
    const second = slots.nth(1);
    const paper = await second.evaluate(el => {
      const { color, backgroundColor } = getComputedStyle(el);
      return { color, backgroundColor };
    });
    await second.click();
    await expect(slots.first()).toHaveCSS("color", paper.color);
    await expect(slots.first()).toHaveCSS("background-color", paper.backgroundColor);
    await expect(journal.getByRole("tabpanel", { name: "线索" }).getByText("暂无", { exact: true })).toBeVisible();
    const slotHeight = await second.evaluate(el => el.getBoundingClientRect().height);
    const crackedHeight = await slots.first().evaluate(el => el.getBoundingClientRect().height);
    await journal.getByRole("button", { name: "起笔" }).click();
    const edge = journal.locator(".edge-slot");
    await expect(edge).toHaveCount(2);
    await expect(edge.nth(1)).toHaveAttribute("aria-pressed", "true");
    expect(await edge.nth(1).evaluate(el => el.getBoundingClientRect().height)).toBe(slotHeight);
    expect(await edge.first().evaluate(el => el.getBoundingClientRect().height)).toBe(crackedHeight);
    await expect(edge.first()).toHaveAttribute("data-cracked", "true");
    await expect(edge.first()).toHaveCSS("background-color", paper.backgroundColor);
    await edge.first().click();
    await expect(journal.getByRole("heading", { name: "借风" })).toBeVisible();
    await journal.getByRole("button", { name: "返回", exact: true }).click();
    await journal.getByRole("tab", { name: "记录", exact: true }).click();
    await expect(journal.locator(".clues")).toBeHidden();
    await expect(journal.locator(".record-strategy")).toHaveText(strategy);
    expect(await journal.locator(".record-strategy").evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await journal.getByRole("button", { name: "复用" }).click();
    await expect(page).toHaveURL(`${target}?pair=34`);
    await expect(page.locator(".draft .codex__item.is-active")).toContainText(other.name);
    await expect(page.getByLabel("策略", { exact: true })).toHaveValue(strategy);
    await expect(journal.locator(".edge-slot")).toHaveCount(0);
    await expect(page.locator(".draft .journal-head a")).toHaveCount(0);
    await page.getByLabel(`查看${character.name}的异闻录`).click();
    await expect(page).toHaveURL(`/yiwenlu/characters/${character.id}`);
    await page.getByRole("button", { name: "返回起笔" }).click();
    await expect(page).toHaveURL(`${target}?pair=34`);
    await expect(page.locator(".draft .codex__item.is-active")).toContainText(other.name);
    await expect(page.getByLabel("策略", { exact: true })).toHaveValue(strategy);
    await expect(journal.getByRole("tab", { name: "记录", exact: true })).toHaveAttribute("aria-selected", "true");
  });
}

test("单门奇术不显示页边按钮，失效奇人不会被静默替换", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockGame(page);
  await page.route(`**/api${path}`, route => route.fulfill({ json: {
    ...context, roster: { ...roster, ability_count: 1 },
    my_challenges: [{ ...history, challenger_character_id: "deleted-person" }],
  } }));
  await page.goto(`${path}?pair=34`);
  const journal = page.locator(".journal");
  await expect(journal.getByRole("tab", { name: "线索", exact: true })).toBeVisible();
  await expect(journal.locator(".edge-slot")).toHaveCount(0);
  await journal.getByRole("tab", { name: "记录", exact: true }).click();
  await journal.getByRole("button", { name: "复用" }).click();
  await expect(page.getByLabel("策略", { exact: true })).toHaveValue(history.strategy);
  await expect(page.getByRole("alert")).toContainText("原奇人已不可出战");
  await expect(page.getByRole("button", { name: "开始推演" })).toBeDisabled();
  await page.locator(".draft .codex__item").first().click();
  await expect(page.getByRole("button", { name: "开始推演" })).toBeEnabled();
});
