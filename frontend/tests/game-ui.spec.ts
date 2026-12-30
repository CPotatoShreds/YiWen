import { test, expect } from "@playwright/test";
import { challenge, mockGame, scenario, roster, history, level } from "./fixtures";

for (const width of [1440, 768, 390]) {
  test(`纸墨游戏主流程在 ${width}px 下可读`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 });
    await mockGame(page);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const base = `/scenarios/${scenario.slug}`;
    const pages: [string, string, RegExp][] = [
      ["home", "/home", /入世集|小天下集|异闻录/],
      ["volumes", "/scenarios", /小天下集/],
      ["volume", base, /夜渡听潮/],
      ["codex", "/yiwenlu", /异闻录/],
      ["levels", "/levels", /入世集/],
      ["level", `/levels/${level.id}`, /山道遇匪/],
      ["roster", `${base}/rosters/${roster.id}`, /撑伞客|夜渡听潮/],
      ["battle", `${base}/rosters/${roster.id}/battle?run=${history.id}`, /夜渡听潮/],
      ["records", `${base}/rosters/${roster.id}/records?run=${history.id}`, /往期记录/],
      ["composer", `${base}/rosters/new`, /刻印奇人/],
      ["settings", "/settings", /设置/],
    ];
    for (const [name, url, expected] of pages) {
      await page.goto(url);
      await expect(page.locator("main")).toContainText(expected);
      await expect(page.locator(".skeleton")).toHaveCount(0);
      await expect(page.locator(".site-header, .site-footer, .mobile-menu-button")).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), fullPage: true });
    }
    expect(errors).toEqual([]);
  });
}

test("空册可创建奇人，经首页返回后仍能读取", async ({ page }) => {
  await mockGame(page, { empty: true });
  await page.goto("/yiwenlu");
  await page.getByRole("button", { name: "新建奇人" }).click();
  await page.getByRole("textbox", { name: "名字" }).fill("听雨客");
  await page.getByRole("button", { name: "收录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "听雨客" })).toBeVisible();
  await page.getByRole("link", { name: "返回首页", exact: true }).click();
  await page.locator("main").getByRole("link", { name: /异闻录/ }).click();
  await expect(page.getByRole("heading", { name: "听雨客" })).toBeVisible();
});

test("放弃修改与删除都可取消，确认框管理焦点", async ({ page }) => {
  await mockGame(page);
  await page.goto("/yiwenlu");
  await page.getByRole("button", { name: "编辑 沈听澜" }).click();
  await page.getByRole("textbox", { name: "名字" }).fill("尚未保存");
  const cancel = page.getByRole("button", { name: "取消", exact: true });
  await cancel.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "名字" })).toHaveValue("尚未保存");
  await expect(cancel).toBeFocused();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("textbox", { name: "名字" })).toBeVisible();
});

test("设置页展示模型、改密与数据区，账号菜单支持 Escape 与层级返回", async ({ page }) => {
  await mockGame(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "修改密码" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "模型配置" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "数据与账号" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const account = page.getByRole("button", { name: "打开账号菜单" });
  await account.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await page.getByRole("link", { name: "返回首页", exact: true }).click();
  await page.locator("main").getByRole("link", { name: /小天下集/ }).click();
  await expect(page).toHaveURL(/\/scenarios$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("编修时切换篇章，取消保留草稿，确认后清除旧表单", async ({ page }) => {
  await mockGame(page);
  await page.goto("/yiwenlu");
  await page.getByRole("button", { name: "编辑 沈听澜" }).click();
  await page.getByRole("textbox", { name: "名字" }).fill("未落定的名字");
  await page.getByRole("tab", { name: /奇术篇/ }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("textbox", { name: "名字" })).toHaveValue("未落定的名字");
  await page.getByRole("tab", { name: /奇术篇/ }).click();
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await expect(page.getByRole("heading", { name: "借风", exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "名字" })).toHaveCount(0);
});

test("推演书页用键盘切换视角，未解锁记录不显示推演全文", async ({ page }) => {
  await mockGame(page, { reading: true });
  await page.goto(`/scenarios/${scenario.slug}/rosters/${roster.id}/battle`);
  await page.getByRole("tab", { name: "推演", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "挑战者视角" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel")).toContainText("我踏过湿漉漉的石阶");
  await page.unrouteAll();
  await mockGame(page);
  await page.goto(`/scenarios/${scenario.slug}/rosters/${roster.id}/records?run=${history.id}`);
  await expect(page.locator("main")).toContainText("我踏过湿漉漉的石阶");
  await expect(page.locator("main")).not.toContainText("送信人在钟响之前借风渡江，将信交付。");
});

test("卷架失败给出重试", async ({ page }) => {
  await mockGame(page, { failedVolumes: true });
  await page.goto("/scenarios");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: /重新|重试/ })).toBeVisible();
});

test("四卡刻印页可在场景、奇人、线索与起笔之间翻页", async ({ page }) => {
  await mockGame(page);
  await page.goto(`/scenarios/${scenario.slug}/rosters/${roster.id}`);
  await expect(page.locator(".deck")).toHaveAttribute("data-pair", "23");
  await page.getByRole("button", { name: "回看场景" }).click();
  await expect(page.locator(".deck")).toHaveAttribute("data-pair", "12");
  await expect(page.getByRole("button", { name: /查看线索/ })).toBeEnabled();
  await page.getByRole("button", { name: /查看线索/ }).click();
  await expect(page.locator(".deck")).toHaveAttribute("data-pair", "23");
  await page.getByRole("button", { name: /起笔/ }).click();
  await expect(page.locator(".deck")).toHaveAttribute("data-pair", "34");
  await expect(page.getByRole("heading", { name: "出战奇人" })).toBeVisible();
  await page.getByRole("link", { name: "返回卷" }).click();
  await expect(page).toHaveURL(`/scenarios/${scenario.slug}`);
});

test("入世集列出篇目并可进入四卡篇目页", async ({ page }) => {
  await mockGame(page);
  await page.goto("/levels");
  const row = page.getByRole("link", { name: /山道遇匪/ });
  await expect(row).toBeVisible();
  await row.hover();
  await expect.poll(() => row.evaluate(el => getComputedStyle(el, "::before").backgroundColor)).toBe("rgba(174, 69, 37, 0.09)");
  expect(await row.evaluate(el => getComputedStyle(el, "::before").maskImage)).toBe("none");
  await row.click();
  await expect(page).toHaveURL(`/levels/${level.id}`);
  await expect(page.locator(".deck")).toHaveAttribute("data-pair", "12");
  await expect(page.getByRole("heading", { name: "山道遇匪" })).toBeVisible();
  await page.getByRole("tab", { name: "胜利条件" }).click();
  await expect(page.locator(".scene").getByRole("tabpanel")).toContainText("在第三声钟响之前");
});

test("篇目只显示已经获得的成就鱼", async ({ page }) => {
  await mockGame(page);
  await page.route("**/api/levels", route => route.fulfill({ json: [
    { ...level, passed: true, all_cracked: false },
    { ...level, id: "insight", number: 2, passed: false, all_cracked: true },
    { ...level, id: "complete", number: 3, passed: true, all_cracked: true },
  ] }));
  await page.goto("/levels");
  const fish = (label: string) => page.getByRole("img", { name: label, exact: true }).locator("svg > g");
  const red = fish("挑战成功 · 奇术尚未全部看破");
  await expect(red).toHaveCount(1);
  await expect(red.locator("path").first()).toHaveAttribute("fill", /-red\)$/);
  const white = fish("挑战尚未成功 · 已看破全部奇术");
  await expect(white).toHaveCount(1);
  await expect(white.locator("path").last()).toHaveAttribute("fill", /-white\)$/);
  const pair = fish("挑战成功 · 已看破全部奇术");
  await expect(pair).toHaveCount(2);
  await expect(pair.locator("circle")).toHaveCount(0);
  for (const brush of await pair.locator("path").all()) await expect(brush).toHaveCSS("stroke", "none");
});

test("新账号直接进入引导并可退出", async ({ page }) => {
  await mockGame(page, { onboarded: false });
  await page.goto("/home");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "退出引导" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("记录名册选中对应对局并展示正文", async ({ page }) => {
  await mockGame(page);
  await page.goto(`/scenarios/${scenario.slug}/rosters/${roster.id}/records?run=${history.id}`);
  const row = page.locator(".run-reader .codex__item").first();
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".run-reader article[aria-label]")).toContainText("我踏过湿漉漉的石阶");
});

test("减少动态效果时仍能导航，账号菜单支持 Escape", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mockGame(page);
  await page.goto("/home");
  const account = page.getByRole("button", { name: "打开账号菜单" });
  await account.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  await page.locator("main").getByRole("link", { name: /小天下集/ }).click();
  await expect(page).toHaveURL(/\/scenarios$/);
  await expect(page.getByRole("heading", { name: /小天下集/, level: 1 })).toBeVisible();
  expect(await page.locator("main").evaluate((el) => el.getAnimations().length)).toBe(0);
});

test("设置页模型方案弹窗保存后关闭并回显", async ({ page }) => {
  await mockGame(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "新建配置" }).click();
  const dialog = page.getByRole("dialog", { name: "新建配置方案" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "方案名称" }).fill("我的方案");
  await dialog.getByLabel("API 密钥").fill("sk-test");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("方案已创建并激活")).toBeVisible();
});

test("推演墨迹不足时显示负余额", async ({ page }) => {
  await mockGame(page);
  await page.route("**/api/llm/credits", route => route.fulfill({ json: { points: -3, available: -3, checked_in: false } }));
  await page.route(`**/api/scenario-challenges/${history.id}`, route => route.fulfill({
    json: { ...challenge, status: "failed", won: null, failure_reason: "insufficient_points" },
  }));
  await page.goto(`/scenarios/${scenario.slug}/rosters/${roster.id}/battle?run=${history.id}`);
  await expect(page.getByText("墨迹不足，当前余额 -3 墨迹。请签到领取墨迹。")).toBeVisible();
  await page.goto("/settings");
  await expect(page.getByText("墨迹余额 -3", { exact: true })).toBeVisible();
});

test("管理员可进入入世集管理并打开编写篇目", async ({ page }) => {
  await mockGame(page, { admin: true });
  await page.goto("/admin/levels");
  await expect(page.getByRole("heading", { name: "入世集管理" })).toBeVisible();
  await expect(page.getByText("山道遇匪")).toBeVisible();
  await page.getByRole("link", { name: "编写篇目" }).click();
  await expect(page).toHaveURL(/\/admin\/levels\/new$/);
  await expect(page.getByRole("heading", { name: "编写篇目" })).toBeVisible();
});
