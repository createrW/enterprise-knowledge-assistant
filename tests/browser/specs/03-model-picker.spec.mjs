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

test("左上角单按钮下拉模型选择器展示可选模型并可切换至 ckb-beta", async ({
  page,
}) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const pickerTrigger = page.getByTestId("workspace-model-trigger");
  await expect(pickerTrigger).toBeVisible();
  await expect(pickerTrigger).toContainText("ckb-alpha");

  await pickerTrigger.click();

  const menu = page.getByTestId("workspace-model-menu");
  await expect(menu).toBeVisible();
  await maybeSaveScreenshot(page, "v3-model-picker.png");

  await menu.locator('button[data-model-id="ckb-beta"]').click();
  await expect(pickerTrigger).toContainText("ckb-beta");

  const tag = `bw-beta-${Date.now()}`;
  await sendChatPrompt(page, `请说明研发部值班要求 ${tag}`);

  await expect(page.getByText(/ckb-beta|mock:beta|RD-7731/).first()).toBeVisible({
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
});
