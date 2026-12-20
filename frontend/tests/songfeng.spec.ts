import { test, expect } from "@playwright/test";
import { challenge, context, history, level, mockGame, roster, scenario } from "./fixtures";

const path = `/scenarios/${scenario.slug}/rosters/${roster.id}`;
const runPath = `**/api/scenario-challenges/${history.id}`;

test("正式路由横渡时等到关卡就绪，减少动态效果时直接返回", async ({ page }) => {
  await mockGame(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/levels", async route => {
    await gate;
    await route.fallback();
  });
  await page.goto("/home");
  await page.getByRole("link", { name: /关卡模式/ }).click();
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
  const positions = () => covers.evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().top));
  const desktop = await positions();
  expect(new Set(desktop).size).toBe(1);
  await expect(covers.last()).toBeInViewport({ ratio: 1 });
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

test("旧关卡链接打开对应对局的记录", async ({ page }) => {
  await mockGame(page);
  await page.route(runPath, route => route.fulfill({ json: {
    ...challenge, scenario_id: level.id, roster_id: level.id, scenario: { ...scenario, level_number: 1 },
  } }));
  await page.goto(`/scenario-challenges/${history.id}`);
  await expect(page).toHaveURL(`/levels/${level.id}/records?run=${history.id}`);
  await expect(page.getByLabel("对局正文")).toContainText("我踏过湿漉漉的石阶");
});

test("首页横幅换成立轴仍然等比显示，入口和标题位置不变", async ({ page }) => {
  await mockGame(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/home");
  const pictures = page.locator(".ink-picture");
  await expect(pictures).toHaveCount(3);
  await page.evaluate(() => document.fonts.ready);
  const bounds = () => page.locator(".home-gate__choice, .home-gate__choice strong").evaluateAll(
    nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  const before = await bounds();
  const original = await pictures.first().evaluate(el => getComputedStyle(el).backgroundImage);
  await page.addStyleTag({ content: ".ink-picture { --picture:var(--art-opponent) }" });
  await expect(pictures.first()).not.toHaveCSS("background-image", original);
  await expect(pictures.first()).toHaveCSS("background-size", "contain");
  expect(await bounds()).toEqual(before);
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
