import { test, expect, type Page } from "@playwright/test";
import { mockGame, ability, character } from "./fixtures";

async function populatedCodex(page: Page) {
  await mockGame(page);
  const abilities = Array.from({ length: 45 }, (_, i) => ({
    ...ability, id: `art-${i + 1}`, name: `奇术${i + 1}`,
    detail: "发动时必须屏息三息，力量只能作用于十步内的轻物。".repeat(20).slice(0, 500),
  }));
  const characters = Array.from({ length: 16 }, (_, i) => ({
    ...character, id: `person-${i + 1}`, name: `奇人${i + 1}`,
    bio: "在江边长大的送信人。\n".repeat(40).slice(0, 500),
    ability_ids: abilities.slice(0, 4).map((a) => a.id),
  }));
  await page.route("**/api/creator/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/abilities")) return route.fulfill({ json: abilities });
    if (path.endsWith("/characters")) return route.fulfill({ json: characters });
    const art = abilities.find((a) => path.endsWith(`/${a.id}`));
    if (art) return route.fulfill({ json: art });
    const selected = characters.find((c) => path.endsWith(`/${c.id}`));
    if (selected) return route.fulfill({ json: { ...selected, abilities: abilities.slice(0, 4) } });
    return route.fulfill({ status: 404, json: { detail: "not found" } });
  });
}

for (const [width, height] of [[1440, 900], [1024, 600], [390, 844]]) {
  test(`异闻录 ${width}×${height}：长名册与卷面均在容器内滚动`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await populatedCodex(page);
    await page.goto("/yiwenlu");
    await expect(page.locator(".codex__item")).toHaveCount(16);
    const create = page.getByRole("button", { name: "新建奇人", exact: true });
    const createBox = await create.boundingBox();
    const list = page.locator(".codex__list");
    const listBox = await list.boundingBox();
    expect(createBox!.y + createBox!.height).toBeLessThanOrEqual(listBox!.y + 1);
    await page.locator(".codex__item").last().click();
    await expect(page.getByRole("heading", { name: "奇人16", exact: true })).toBeVisible();
    const sheet = page.locator(".codex__sheet");
    const sheetScrollable = await sheet.evaluate((el) => el.scrollHeight > el.clientHeight);
    if (sheetScrollable) {
      await sheet.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await sheet.locator(".codex__hint").last().scrollIntoViewIfNeeded();
      expect(await sheet.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    }
    if (width >= 961) {
      expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    } else {
      expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "编辑 奇人16" }).click();
    await expect(page.getByRole("button", { name: "保存", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`codex-${width}.png`), fullPage: true });
  });
}

test("奇人与奇术互跳不再生成来处返回控件", async ({ page }) => {
  await populatedCodex(page);
  await page.goto("/yiwenlu");
  const selected = page.locator(".codex__rail .codex__item.is-active");
  const mask = () => selected.evaluate(el => getComputedStyle(el, "::before").maskImage);
  await expect.poll(mask).toBe("none");
  await page.locator(".codex__slot").first().click();
  await expect(page).toHaveURL(/\/yiwenlu\/abilities\/art-1$/);
  await expect(page.getByRole("button", { name: "新建奇术", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^回到 / })).toHaveCount(0);
  await expect.poll(mask).toBe("none");
  const carrier = page.locator(".codex__carrier").first();
  const createMask = await page.getByRole("button", { name: "新建奇术" }).evaluate(el => getComputedStyle(el, "::before").maskImage);
  expect(await carrier.evaluate(el => getComputedStyle(el, "::before").maskImage)).toBe(createMask);
  await carrier.hover();
  await expect.poll(() => carrier.evaluate(el => getComputedStyle(el, "::before").backgroundColor)).toBe("rgba(181, 58, 37, 0.16)");
  await page.mouse.down();
  await expect.poll(() => carrier.evaluate(el => getComputedStyle(el, "::before").backgroundColor)).toBe("rgb(157, 52, 37)");
  await expect(page).toHaveURL(/\/yiwenlu\/abilities\/art-1$/);
  await page.mouse.up();
  await expect(page).toHaveURL(/\/yiwenlu\/characters\/person-1$/);
  await expect(page.getByRole("button", { name: /^回到 / })).toHaveCount(0);
});
