import { expect, test } from "@playwright/test";
import { ALICE_STATE, maybeSaveScreenshot, sendChatPrompt } from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("纯文本提问自动显示 skills 状态提示并流式返回纯净回答", async ({ page }) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  await expect(page.getByText("新建对话")).toBeVisible();

  await sendChatPrompt(page, "研发部的值班交接口令是什么？");

  const skillBadge = page.getByTestId("loaded-skills-status");
  await expect(skillBadge).toBeVisible({ timeout: 10_000 });
  await expect(skillBadge).toContainText(/skills:\s*oncall-runbook\s+loaded/);

  const answerRegion = page.getByText(/RD-7731/).first();
  await expect(answerRegion).toBeVisible({ timeout: 30_000 });

  await expect(page.getByRole("button", { name: "定位原文" })).toHaveCount(0);

  await maybeSaveScreenshot(page, "v3-chat-citations.png");
});
