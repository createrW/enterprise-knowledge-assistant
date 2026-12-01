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

test("管理员模型调用统计页展示汇总卡片、TTFT 图表与明细表", async ({
  page,
}) => {
  const token = await apiLogin(
    process.env.CKB_ADMIN_USERNAME,
    process.env.CKB_ADMIN_PASSWORD
  );
  const pre = await apiRequest("/admin/model-stats", { token });
  if (!pre.data?.models?.length) {
    const createRes = await apiRequest("/workspace/new", {
      method: "POST",
      token,
      json: { name: `stats-warmup-${Date.now()}` },
    });
    const slug = createRes.data?.workspace?.slug;
    if (slug) {
      try {
        await apiRequest(`/workspace/${slug}/chat`, {
          method: "POST",
          token,
          json: { message: "你好", mode: "chat" },
        });
      } finally {
        await apiRequest(`/workspace/${slug}`, { method: "DELETE", token });
      }
    }
  }

  await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });

  await expect(
    page.getByRole("heading", { name: "模型调用统计与延迟监控" })
  ).toBeVisible();
  await expect(page.getByText("总调用次数")).toBeVisible();
  await expect(page.getByText("综合错误率")).toBeVisible();
  await expect(page.getByText("最高 TTFT p95")).toBeVisible();

  await expect(page.getByText(/流式首字延迟 TTFT 分位数对比/)).toBeVisible();
  await expect(page.getByText("ckb-alpha").first()).toBeVisible({
    timeout: 15_000,
  });

  await expect
    .poll(
      async () => {
        const rects = page.locator(".recharts-bar-rectangle path, .recharts-bar-rectangle rect");
        const count = await rects.count();
        for (let i = 0; i < count; i += 1) {
          const box = await rects.nth(i).boundingBox();
          if (box && box.height > 15) return true;
        }
        return false;
      },
      { timeout: 10_000 }
    )
    .toBeTruthy();

  await maybeSaveScreenshot(page, "v3-model-stats.png");
});
