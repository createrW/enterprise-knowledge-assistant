import { expect, test } from "@playwright/test";
import { ALICE_STATE, maybeSaveScreenshot } from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 375, height: 812 },
});

test("移动端 375x812 视口下模型选择器与语言切换按钮互不重叠且不出界", async ({
  page,
}) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const picker = page.getByTestId("workspace-model-trigger");
  const langBtn = page.getByTestId("global-language-switcher");
  await expect(picker).toBeVisible({ timeout: 15_000 });
  await expect(langBtn).toBeVisible({ timeout: 15_000 });

  const pBox = await picker.boundingBox();
  const lBox = await langBtn.boundingBox();
  expect(pBox).not.toBeNull();
  expect(lBox).not.toBeNull();

  // 两控件水平范围均不得溢出 375px 视口
  expect(pBox.x).toBeGreaterThanOrEqual(0);
  expect(pBox.x + pBox.width).toBeLessThanOrEqual(375);
  expect(lBox.x).toBeGreaterThanOrEqual(0);
  expect(lBox.x + lBox.width).toBeLessThanOrEqual(375);

  // 两控件边界框严格不相交
  const overlapsX =
    pBox.x < lBox.x + lBox.width && lBox.x < pBox.x + pBox.width;
  const overlapsY =
    pBox.y < lBox.y + lBox.height && lBox.y < pBox.y + pBox.height;
  expect(overlapsX && overlapsY).toBe(false);
  await maybeSaveScreenshot(page, "v4-mobile-375x812.png");
});
