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

test("左上角平铺模型胶囊直接展示可选模型并可单次点击切换至 ckb-beta", async ({
  page,
}) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const pillGroup = page.getByTestId("workspace-model-pills");
  await expect(pillGroup).toBeVisible();

  const alphaPill = pillGroup.locator('button[data-model-id="ckb-alpha"]');
  const betaPill = pillGroup.locator('button[data-model-id="ckb-beta"]');
  await expect(alphaPill).toBeVisible();
  await expect(betaPill).toBeVisible();
  await expect(alphaPill).toHaveAttribute("aria-pressed", "true");

  await maybeSaveScreenshot(page, "v3-model-picker.png");

  await betaPill.click();
  await expect(betaPill).toHaveAttribute("aria-pressed", "true");
  await expect(alphaPill).toHaveAttribute("aria-pressed", "false");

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
