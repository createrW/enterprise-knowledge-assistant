import { expect, test } from "@playwright/test";
import { ALICE_STATE, maybeSaveScreenshot } from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("上游 TTFT 超时时前端展示可读提示，点击切换模型可打开白名单下拉", async ({
  page,
}) => {
  await page.route(
    /\/api\/workspace\/rd(?:\/thread\/[^/]+)?\/stream-chat$/,
    async (route) => {
    const sseBody = [
      ": keepalive\n\n",
      `data: ${JSON.stringify({ uuid: "u-ttft", type: "promptChatId", chatId: 999999 })}\n\n`,
      `data: ${JSON.stringify({
        uuid: "u-ttft",
        type: "abort",
        textResponse: null,
        sources: [],
        close: true,
        error: "Upstream model timed out before first token (20s).",
        errorKind: "ttft_timeout",
      })}\n\n`,
    ].join("");
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      },
      body: sseBody,
    });
  });

  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const input = page.locator("#primary-prompt-input");
  await expect(input).toBeVisible();
  await input.fill("触发首字超时错误恢复测试");
  await input.press("Enter");

  const alert = page.getByTestId("chat-error-alert");
  await expect(alert).toBeVisible({ timeout: 10_000 });
  await expect(alert).toHaveAttribute("data-error-kind", "ttft_timeout");
  await expect(alert).toContainText(/20\s*(秒|s)/);

  const switchBtn = page.getByTestId("error-switch-model-btn");
  await expect(switchBtn).toBeVisible();
  await switchBtn.click();

  await expect(page.getByTestId("workspace-model-menu")).toBeVisible();
  await maybeSaveScreenshot(page, "v4-ttft-switch-model.png");
});
