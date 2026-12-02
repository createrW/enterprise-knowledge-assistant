import { expect, test } from "@playwright/test";
import { ALICE_STATE, maybeSaveScreenshot, sendChatPrompt } from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("流式回答、来源展开、定位原文高亮与中文界面文案", async ({ page }) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("新建对话")).toBeVisible();

  await sendChatPrompt(page, "研发部的值班交接口令是什么？");

  const answerRegion = page.getByText(/RD-7731/).first();
  await expect(answerRegion).toBeVisible({ timeout: 30_000 });

  const sourcesBtn = page.getByRole("button", { name: /来源/ }).last();
  await expect(sourcesBtn).toBeVisible();
  await sourcesBtn.click();

  await expect(page.getByText("研发部值班手册.pdf").last()).toBeVisible();
  await page.getByText("研发部值班手册.pdf").last().click();

  const locateBtn = page.getByRole("button", { name: "定位原文" }).first();
  await expect(locateBtn).toBeVisible();
  await locateBtn.click();

  const viewerDialog = page.getByRole("dialog");
  await expect(viewerDialog).toBeVisible();
  await expect(viewerDialog.getByText(/引用片段已高亮/)).toBeVisible();
  await expect(viewerDialog.locator("mark").first()).toBeVisible();

  await maybeSaveScreenshot(page, "v3-chat-citations.png");

  await page.keyboard.press("Escape");
  await expect(viewerDialog).toHaveCount(0);
});
