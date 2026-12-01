import { expect, test } from "@playwright/test";
import {
  ALICE_STATE,
  maybeSaveScreenshot,
  mockBLog,
  sendChatPrompt,
} from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("工作区模型选择器展示提供方徽标并可切换至 ckb-beta", async ({ page }) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const pickerBtn = page.locator("button[aria-controls]").filter({ hasText: "ckb-alpha" }).first();
  await expect(pickerBtn).toBeVisible();
  await expect(pickerBtn).toContainText(/Mock A（模拟自部署）|Generic OpenAI/);

  await pickerBtn.click();

  const panel = page.locator('[role="group"]').filter({ hasText: "ckb-beta" }).first();
  await expect(panel).toBeVisible();
  await maybeSaveScreenshot(page, "v3-model-picker.png");

  await panel.getByRole("button", { name: /ckb-beta/ }).click();
  await expect(
    page.locator("button[aria-controls]").filter({ hasText: "ckb-beta" }).first()
  ).toBeVisible();

  const tag = `bw-beta-${Date.now()}`;
  await sendChatPrompt(page, `请说明研发部值班要求 ${tag}`);

  await expect(page.getByText(/ckb-beta|mock:beta/).first()).toBeVisible({
    timeout: 30_000,
  });

  await expect
    .poll(
      async () => {
        const entries = await mockBLog(tag);
        return entries.some((entry) => entry.model === "ckb-beta");
      },
      { timeout: 15_000 }
    )
    .toBeTruthy();

  void panel;
});
