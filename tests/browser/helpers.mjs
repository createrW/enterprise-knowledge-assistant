import path from "node:path";
import { expect } from "@playwright/test";

export const AUTH_DIR = "/workspace/.research/_work/pw-auth";
export const ADMIN_STATE = path.join(AUTH_DIR, "admin.json");
export const ALICE_STATE = path.join(AUTH_DIR, "alice.json");
export const UI_SHOTS_DIR = "/workspace/docs/validation/ui";

export function baseUrl() {
  return (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");
}

export function mockBUrl() {
  return (process.env.CKB_MOCK_B_URL || "http://mock-llm-b:8080").replace(/\/$/, "");
}

export async function apiRequest(route, { method = "GET", token, json } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl()}/api${route}`, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data, text };
}

export async function apiLogin(username, password) {
  const res = await apiRequest("/request-token", {
    method: "POST",
    json: { username, password },
  });
  if (!res.ok || !res.data?.token) {
    throw new Error(`API 登录失败 ${username}: HTTP ${res.status} ${res.text}`);
  }
  return res.data.token;
}

export async function mockBLog(contains = null) {
  const token = process.env.CKB_MOCK_TEST_TOKEN;
  const headers = token ? { "x-mock-token": token } : {};
  const qs = contains ? `?contains=${encodeURIComponent(contains)}` : "";
  const res = await fetch(`${mockBUrl()}/__log${qs}`, { headers });
  if (!res.ok) {
    throw new Error(`读取 mock-llm-b /__log 失败: HTTP ${res.status}`);
  }
  const data = await res.json();
  return data?.entries || [];
}

export async function sendChatPrompt(page, text) {
  const input = page.locator("#primary-prompt-input");
  await expect(input).toBeVisible();
  await expect(input).toBeEnabled();
  await input.fill(text);
  await input.press("Enter");
}

export async function maybeSaveScreenshot(page, filename) {
  if (process.env.CKB_UPDATE_SCREENSHOTS !== "1") return;
  await page.screenshot({
    path: path.join(UI_SHOTS_DIR, filename),
    fullPage: false,
  });
}
