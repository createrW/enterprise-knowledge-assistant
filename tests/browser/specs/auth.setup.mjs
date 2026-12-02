import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test as setup } from "@playwright/test";

const AUTH_DIR = "/workspace/.research/_work/pw-auth";
const ADMIN_STATE = path.join(AUTH_DIR, "admin.json");
const ALICE_STATE = path.join(AUTH_DIR, "alice.json");

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

async function loginAndSaveState(browser, baseURL, username, password, statePath) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1600, height: 1000 },
    locale: "zh-CN",
  });
  try {
    const page = await context.newPage();
    const res = await context.request.post("/api/request-token", {
      data: { username, password },
    });
    const bodyText = await res.text();
    expect(res.ok(), `登录失败 ${username}: HTTP ${res.status()} ${bodyText}`).toBeTruthy();
    const data = JSON.parse(bodyText);
    expect(data?.valid && data?.token, `无效登录响应: ${bodyText}`).toBeTruthy();

    await context.addInitScript(
      ({ user, token }) => {
        window.localStorage.setItem("anythingllm_user", JSON.stringify(user));
        window.localStorage.setItem("anythingllm_authToken", token);
        window.localStorage.setItem(
          "anythingllm_authTimestamp",
          String(Number(new Date()))
        );
        window.localStorage.setItem("i18nextLng", "zh");
      },
      { user: data.user, token: data.token }
    );
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator("body")).not.toContainText("Login to your account");
    await expect(page.locator("body")).not.toContainText("请输入用户名");
    await context.storageState({ path: statePath, indexedDB: true });
  } finally {
    await context.close();
  }
}

setup("authenticate admin and alice", async ({ browser, baseURL }) => {
  mkdirSync(AUTH_DIR, { recursive: true });
  await loginAndSaveState(
    browser,
    baseURL,
    requireEnv("CKB_ADMIN_USERNAME"),
    requireEnv("CKB_ADMIN_PASSWORD"),
    ADMIN_STATE
  );
  await loginAndSaveState(
    browser,
    baseURL,
    "alice",
    requireEnv("CKB_ALICE_PASSWORD"),
    ALICE_STATE
  );
});
