import { randomBytes } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { mockGame } from "./fixtures";

test.use({ reducedMotion: "reduce" });
const next = (page: Page) => page.getByRole("button", { name: "下一步", exact: true }).click();
async function speak(page: Page, lines: number) {
  for (let i = 0; i < lines; i++) await page.locator(".guide-line").click();
}
async function intro(page: Page) {
  await expect(page.locator(".guide-ring")).toBeVisible();
  await page.locator(".guide-boat").click();
  await speak(page, 6);
  const gift = page.locator(".home-entry:visible");
  await expect(gift).toHaveCount(1);
  await expect(gift.getByRole("heading", { name: "异闻录" })).toBeVisible();
  const rect = await gift.boundingBox();
  expect(Math.abs(rect!.x + rect!.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(1);
  await page.locator('a[href="/yiwenlu"]').click();
}
async function openFirstPiece(page: Page) {
  await speak(page, 1);
  await speak(page, 2);
  await page.getByRole("link", { name: /入世集/ }).click();
  await speak(page, 1);
  await page.locator("a.level-row").first().click();
  await speak(page, 2);
  await page.getByRole("tab", { name: "胜利条件" }).click();
  await expect(page.getByRole("tab", { name: "胜利条件" })).toHaveAttribute("aria-selected", "true");
  await page.getByText("查看线索").click();
  await speak(page, 2);
  await page.getByRole("tab", { name: "记录", exact: true }).click();
  await expect(page.locator(".journal-content.records .clue-empty")).toHaveText("暂无");
  await page.getByRole("tab", { name: "线索", exact: true }).click();
  await page.getByText("起笔", { exact: true }).click();
  await speak(page, 2);
  await page.getByRole("button", { name: /查看.*的异闻录/ }).first().click();
  await speak(page, 1);
  await page.getByRole("link", { name: "返回起笔" }).click();
  await page.locator(".draft .codex__item").first().click();
}
async function book(page: Page, reload: boolean) {
  await expect(page.getByText("奇人篇尚空")).toBeVisible();
  await page.getByRole("button", { name: "新建奇人" }).click();
  await page.getByRole("button", { name: "随机生成" }).click();
  await expect(page.locator(".codex__name-input")).toHaveValue(/照溪娘|白七郎|温砚/);
  await page.locator(".codex__sheet textarea").fill("书生");
  if (reload) {
    await page.reload();
    await expect(page.locator(".codex__sheet textarea")).toHaveValue("书生");
  }
  await page.getByRole("button", { name: "收录", exact: true }).click();
  await expect(page.getByRole("tab", { name: /奇术篇/ })).toBeVisible();
  await expect(page.getByText("翻到奇术篇。")).toHaveCount(0);
  await page.getByRole("tab", { name: /奇术篇/ }).click();
  await expect(page.getByText("奇术篇尚空")).toBeVisible();
  await page.getByRole("button", { name: "新建奇术" }).click();
  await expect(page.getByRole("button", { name: "使用配套奇术" })).toBeVisible();
  await page.getByRole("button", { name: "随机生成" }).click();
  await expect(page.locator(".codex__name-input")).toHaveValue(/借影渡|灯下客|封字诀/);
  await page.getByRole("button", { name: "收录", exact: true }).click();
  await expect(page.locator(".guide-hint")).toContainText("回到奇人篇");
  await page.getByRole("tab", { name: /奇人篇/ }).click();
  await page.getByTitle("编辑", { exact: true }).click();
  await page.locator(".codex__pick-item").click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".guide-hint")).toContainText("回到渡口");
  await page.locator(".nav-back").click();
}

test("初遇、光圈拦截、随机收录、装配及本机续写", async ({ page }) => {
  await mockGame(page, { empty: true, onboarded: false, locked: true });
  await page.goto("/home");
  await intro(page);
  await expect(page.locator(".guide-hint")).toContainText("从奇人篇起笔");
  await page.locator(".nav-back").click();
  await expect(page).toHaveURL(/yiwenlu/);
  await book(page, true);
  await expect(page.locator(".guide-line")).toContainText("纸上的本事");
  await page.getByText("退出引导").click();
  await page.reload();
  await expect(page.getByText("已锁定 · 通过入世集前三篇开启")).toBeVisible();
  await expect(page.locator(".guide-layer")).toHaveCount(0);
  await page.goto("/scenarios");
  await expect(page).toHaveURL(/home/);
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /小天下集.*解锁/ })).toBeDisabled();
});

test("窄屏自由填写并留空介绍", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockGame(page, { empty: true, onboarded: false, locked: true });
  await page.goto("/home");
  await intro(page);
  await page.getByRole("button", { name: "新建奇人" }).click();
  await page.getByText("自行编写").click();
  await expect(page.getByText("下一步")).toHaveCount(0);
  await page.locator(".codex__name-input").fill("山客");
  await page.getByRole("button", { name: "收录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "山客" })).toBeVisible();
});

for (const chapter of ["初见蓑翁", "异闻录", "入世集", "小天下集"]) {
  test("重温不写入 · " + chapter, async ({ page }) => {
    await mockGame(page);
    const writes: string[] = [];
    page.on("request", req => {
      if (req.url().includes("/api/") && req.method() !== "GET") writes.push(req.url());
    });
    await page.goto("/settings");
    await page.getByRole("button", { name: chapter, exact: true }).click();
    if (chapter === "初见蓑翁") await intro(page);
    if (chapter === "异闻录") await book(page, false);
    if (chapter === "入世集") {
      await openFirstPiece(page);
      await page.getByText("填入范例").click();
      await next(page);
      await page.getByText("开始推演", { exact: true }).click();
      await speak(page, 3);
      await page.locator(".guess-fab").click();
      await page.getByText("填入范例").click();
      await next(page);
      await page.locator(".guess-submit").click();
      await expect(page.locator(".guess-log")).toContainText("部分是");
      await next(page);
      await speak(page, 2);
    }
    if (chapter === "小天下集") {
      await speak(page, 1);
      await expect(page.locator(".volume-cover")).toHaveCount(2);
      await page.locator(".volume-cover").last().click();
      await expect(page).toHaveURL(/scenarios\/pass$/);
      await page.locator(".scenario-roster-card").click();
      await page.getByText("起笔", { exact: true }).click();
      await next(page);
      await page.locator(".nav-back").click();
      await page.getByRole("link", { name: "刻印奇人" }).click();
      await page.locator(".imprint .codex__item").click();
      await next(page);
      await page.locator(".imprint footer .btn-primary").click();
      await page.getByText("完成引导").click();
    }
    await expect(page).toHaveURL(/settings$/);
    await expect(page.locator(".guide-layer")).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("隔离服务 · 注册到首局及首次点评", async ({ page }) => {
  test.skip(process.env.E2E_SIMULATOR !== "1", "需要连接独立测试库和模拟模型");
  const token = randomBytes(6).toString("hex");
  await page.goto("/register");
  await page.getByRole("textbox").first().fill("引路" + token);
  await page.locator("#reg-password").fill(token);
  await page.getByRole("checkbox").check();
  await page.getByText("注册并入座").click();
  await intro(page);
  await book(page, true);
  await openFirstPiece(page);
  await page.getByText("填入范例").click();
  await next(page);
  await page.getByText("开始推演", { exact: true }).click();
  await expect(page).toHaveURL(/battle.*run=/);
  await page.reload();
  await speak(page, 3);
  await page.locator(".guess-fab").click();
  await page.getByText("填入范例").click();
  await next(page);
  await page.locator(".guess-submit").click();
  await expect(page.locator(".guide-hint")).toContainText("看过点评", { timeout: 15000 });
  await next(page);
  await speak(page, 4);
  await expect(page.locator(".guide-layer")).toHaveCount(0);
  await expect(page.locator(".sealed")).toBeVisible();
  await expect.poll(async () => (await (await page.request.get("/api/auth/me")).json()).guide.step).toBe("waiting");
  const level = (await (await page.request.get("/api/levels")).json())[0];
  const state = await (await page.request.get("/api/levels/" + level.id)).json();
  expect(state.my_progress.guess_credits).toBe(2);
  expect(state.my_challenges).toHaveLength(1);
  expect((await (await page.request.get("/api/llm/credits")).json()).points).toBeLessThan(100);
});

test("首段跳过后首次入集询问，拒绝后不再提示", async ({ page }) => {
  await mockGame(page, { onboarded: false });
  await page.goto("/home");
  await page.getByText("退出引导").click();
  await page.getByRole("link", { name: /小天下集/ }).click();
  await expect(page.getByText("小天下集已开卷")).toBeVisible();
  await page.getByText("跳过引导").click();
  await page.getByRole("link", { name: "返回首页" }).click();
  await page.getByRole("link", { name: /小天下集/ }).click();
  await expect(page.locator(".volume-cover")).toBeVisible();
  await expect(page.locator(".guide-layer")).toHaveCount(0);
});
