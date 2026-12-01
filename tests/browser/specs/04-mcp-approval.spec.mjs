import { expect, test } from "@playwright/test";
import {
  ADMIN_STATE,
  ALICE_STATE,
  maybeSaveScreenshot,
  sendChatPrompt,
} from "../helpers.mjs";

test.use({
  storageState: ALICE_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("MCP 写操作需经确认后执行，并写入工具调用审计日志", async ({
  page,
  browser,
}) => {
  await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

  const marker = `bw-mcp-${Date.now()}`;
  await sendChatPrompt(page, `@agent 请给 TKT-RD-1042 添加评论 ${marker}`);

  const approvalDialog = page.getByRole("alertdialog");
  await expect(approvalDialog).toBeVisible({ timeout: 30_000 });
  await expect(approvalDialog).toContainText(/ticket_comment/);

  await maybeSaveScreenshot(page, "v3-mcp-approval.png");

  await approvalDialog.getByRole("button", { name: "批准" }).click();
  await expect(
    page.getByText(/已批准本次工具调用/).last()
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("成功").last()).toBeVisible({ timeout: 30_000 });

  const adminCtx = await browser.newContext({
    storageState: ADMIN_STATE,
    viewport: { width: 1600, height: 1000 },
    locale: "zh-CN",
  });
  try {
    const adminPage = await adminCtx.newPage();
    await adminPage.goto("/settings/tool-call-logs", {
      waitUntil: "domcontentloaded",
    });

    await expect(adminPage.getByText("筛选命中总数")).toBeVisible();
    await expect(
      adminPage.locator("table, [role='table']").getByText(/ticket_comment/).first()
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      adminPage.locator("table, [role='table']").getByText("成功").first()
    ).toBeVisible();

    await maybeSaveScreenshot(adminPage, "v3-tool-call-logs.png");
  } finally {
    await adminCtx.close();
  }
});
