import { expect, test } from "@playwright/test";
import {
  ADMIN_STATE,
  apiLogin,
  apiRequest,
  maybeSaveScreenshot,
} from "../helpers.mjs";

test.use({
  storageState: ADMIN_STATE,
  viewport: { width: 1600, height: 1000 },
});

test("管理员上传文档、移动到工作区并保存嵌入直至已索引", async ({ page }) => {
  const token = await apiLogin(
    process.env.CKB_ADMIN_USERNAME,
    process.env.CKB_ADMIN_PASSWORD
  );
  const stamp = Date.now();
  const wsName = `浏览器索引测试-${stamp}`;
  const fileName = `idx-e2e-${stamp}.txt`;

  const created = await apiRequest("/workspace/new", {
    method: "POST",
    token,
    json: { name: wsName },
  });
  expect(created.ok, `创建临时工作区失败: ${created.text}`).toBeTruthy();
  const slug = created.data?.workspace?.slug;
  expect(slug).toBeTruthy();

  try {
    await page.goto(`/workspace/${slug}`, { waitUntil: "domcontentloaded" });

    const wsLink = page.locator(`a[href="/workspace/${slug}"]`).first();
    await expect(wsLink).toBeVisible();

    const uploadBtn = wsLink
      .locator('button[data-tooltip-id="upload-workspace"]')
      .first();
    await uploadBtn.click({ force: true });

    const dropzone = page
      .locator("div")
      .filter({ has: page.locator('input[type="file"]') })
      .filter({ hasText: "点击上传或拖放文件" })
      .last();
    await expect(dropzone).toBeVisible();
    await dropzone.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: "text/plain",
      buffer: Buffer.from(
        `Playwright real-browser indexing verification marker IDX-${stamp}.\n`,
        "utf8"
      ),
    });

    const searchBox = page.getByPlaceholder("搜索文档");
    await expect(searchBox).toBeVisible();
    await searchBox.fill(fileName);

    const uploadedFileText = page.getByText(fileName).first();
    await expect(uploadedFileText).toBeVisible({ timeout: 30_000 });
    await uploadedFileText.click();

    const moveBtn = page.getByRole("button", { name: "移动到工作区" });
    await expect(moveBtn).toBeVisible();
    await moveBtn.click();

    const saveEmbedBtn = page.getByRole("button", { name: "保存并嵌入" });
    await expect(saveEmbedBtn).toBeVisible();
    await saveEmbedBtn.click();

    await expect
      .poll(
        async () => {
          const res = await apiRequest(`/workspace/${slug}`, { token });
          const docs = res.data?.workspace?.documents || [];
          return docs.some((d) => String(d.docpath || d.filename || "").includes(fileName));
        },
        { timeout: 60_000 }
      )
      .toBeTruthy();

    await expect(page.getByTitle(fileName).first()).toBeVisible({
      timeout: 30_000,
    });

    await maybeSaveScreenshot(page, "v3-indexing.png");
  } finally {
    await apiRequest(`/workspace/${slug}`, { method: "DELETE", token });
  }
});
