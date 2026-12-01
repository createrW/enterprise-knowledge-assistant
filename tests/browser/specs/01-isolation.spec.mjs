import { expect, test } from "@playwright/test";
import { ALICE_STATE } from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("alice 仅见研发部且无法访问财务部工作区", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });

  await expect(page.locator('a[href="/workspace/rd"]').first()).toBeVisible();
  await expect(page.locator('a[href="/workspace/finance"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "财务部", exact: true })).toHaveCount(0);

  await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
  await expect(
    page.getByText(/未找到工作区|Workspace not found/)
  ).toBeVisible();
  await expect(page.locator("#primary-prompt-input")).toHaveCount(0);
});
