import { expect, test } from "@playwright/test";
import { mockGame, scenario, roster } from "./fixtures";

for (const width of [1440, 768, 390]) {
  test(`后台、卷页和设置在 ${width}px 下可操作`, async ({ page }, info) => {
    await mockGame(page, { admin: true });
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const daily = [12, 24, 31, 21, 10, 40, 22].map((count, i) => ({ date: "2026-12-" + (11 + i), count }));
    const path = "/api/scenario-challenges/00000000-0000-0000-0000-000000000000/stream";
    const routes = {
      "/admin/stats": { total_users: 31, total_abilities: 49 },
      "/admin/traffic": { total_requests: 160, last_24h: 22, avg_ms: 12.8, daily,
        endpoints: [{ path, count: 75, avg_ms: 12 }], recent: [{ id: 1, path, method: "GET", status_code: 200, duration_ms: 100 }] },
      "/admin/users": [{ id: 2, username: "江上月", is_admin: true, ability_count: 16 }],
      "/admin/abilities": [{ id: "art", name: "夜渡", effect: "踏水而行。", detail: "夜里方能施展。", understanding: "" }],
      "/admin/scenarios": [{ ...scenario, rules: [], status: "draft" }],
    };
    for (const [url, json] of Object.entries(routes)) {
      await page.route("**/api" + url, route => route.fulfill({ json }));
    }
    const check = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(true);
      await page.screenshot({ path: info.outputPath(name + ".png"), fullPage: true });
    };
    await page.goto("/admin");
    await expect(page.getByText("近七日请求", { exact: true })).toBeVisible();
    await check("dashboard");
    const nav = page.getByRole("navigation", { name: "后台导航" });
    for (const [label, body, name] of [
      ["异闻师", "江上月", "users"], ["奇术", "夜渡", "abilities"], ["流量", "接口排行", "traffic"],
      ["入世集管理", "山道遇匪", "levels"], ["小天下集", scenario.name, "scenarios"],
    ]) {
      const link = nav.getByRole("link", { name: label, exact: true });
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.locator(".admin-paper")).toContainText(body);
      await check(name);
      if (name === "users") {
        await page.getByRole("button", { name: "新增" }).click();
        await expect(page.getByLabel("名号", { exact: true })).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "新增" })).toBeFocused();
      }
    }
    await page.getByText("查看卷面").click();
    await expect(page.getByRole("tabpanel")).toHaveText("无");
    await page.getByRole("link", { name: "立卷" }).click();
    await expect(page.getByLabel("卷名", { exact:true })).toBeVisible();
    await check("editor");
    await page.goto("/settings");
    await expect(page.getByLabel("模型来源")).toBeVisible();
    await check("settings");
    await page.route("**/api/scenarios/" + scenario.slug + "/rosters", route => route.fulfill({
      json: Array.from({ length: 12 }, (_, i) => ({ ...roster, id: "roster-" + i, character_bio: roster.character_bio.repeat(20) })),
    }));
    await page.goto("/scenarios/" + scenario.slug);
    await expect(page.locator(".scenario-roster-card")).toHaveCount(12);
    const picture = page.locator(".volume-scene .ink-picture");
    const bounds = await picture.boundingBox();
    expect(bounds?.width).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "规则" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tabpanel")).toContainText(scenario.victory_condition);
    await expect(page.getByRole("link", { name: "刻印奇人" })).toBeVisible();
    expect(await picture.boundingBox()).toEqual(bounds);
    if (width === 1440) await check("volume");
    await page.locator(".scenario-roster-card").last().click();
    await expect(page).toHaveURL(/rosters\/roster-11/);
  });
}
