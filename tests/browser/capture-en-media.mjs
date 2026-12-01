// Capture all English README UI screenshots (1600x1000) and a 60-90s HD live
// walkthrough video (1280x800) against the isolated all-English test stack.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { chromium, expect } from "@playwright/test";

const BASE_URL = (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");
const MOCK_A_URL = (process.env.CKB_MOCK_A_URL || "http://mock-llm-a:8080").replace(/\/$/, "");
const MOCK_B_URL = (process.env.CKB_MOCK_B_URL || "http://mock-llm-b:8080").replace(/\/$/, "");
const MOCK_C_URL = (process.env.CKB_MOCK_C_URL || "http://mock-llm-c:8080").replace(/\/$/, "");
const MOCK_TOKEN = process.env.CKB_MOCK_TEST_TOKEN || "";

const OUT_DIR = "/workspace/docs/validation/ui/en";
const VIDEO_TMP_DIR = "/workspace/.research/_work/en-video-raw";
const V2_SPEC_PATH = "/workspace/demo/docs-en/rd-api-spec-v2-en.txt";

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

async function apiJson(route, { method = "GET", token, json } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE_URL}/api${route}`, {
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
  if (!res.ok) {
    throw new Error(`${method} /api${route} -> HTTP ${res.status}: ${text}`);
  }
  return data;
}

async function mockAdmin(baseUrl, route, { method = "POST", json } = {}) {
  const headers = {};
  if (MOCK_TOKEN) headers["x-mock-token"] = MOCK_TOKEN;
  if (json !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  if (!res.ok) {
    throw new Error(`${method} ${baseUrl}${route} -> HTTP ${res.status}`);
  }
  return res.json();
}

async function loginCredentials(username, password) {
  const data = await apiJson("/request-token", {
    method: "POST",
    json: { username, password },
  });
  if (!data?.valid || !data?.token) {
    throw new Error(`Login failed for ${username}`);
  }
  return { user: data.user, token: data.token };
}

async function applyAuth(page, auth) {
  await page.evaluate(
    ({ user, token }) => {
      window.localStorage.setItem("anythingllm_user", JSON.stringify(user));
      window.localStorage.setItem("anythingllm_authToken", token);
      window.localStorage.setItem("anythingllm_authTimestamp", String(Date.now()));
      window.localStorage.setItem("i18nextLng", "en");
    },
    auth
  );
}

async function openAuthenticatedContext(browser, auth, viewport = { width: 1600, height: 1000 }) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    locale: "en-US",
    viewport,
  });
  const page = await context.newPage();
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await applyAuth(page, auth);
  return { context, page };
}

async function sendPrompt(page, text, { typeDelayMs = 0 } = {}) {
  const input = page.locator("#primary-prompt-input");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await input.click();
  if (typeDelayMs > 0) {
    await input.fill("");
    await input.pressSequentially(text, { delay: typeDelayMs });
  } else {
    await input.fill(text);
  }
  await input.press("Enter");
}

async function saveShot(page, filename) {
  const target = path.join(OUT_DIR, filename);
  await page.screenshot({ path: target, fullPage: false });
  console.log(`[shot] saved ${filename}`);
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function paceTo(startMs, targetElapsedMs, minHoldMs = 1000) {
  const nowElapsed = Date.now() - startMs;
  const remaining = Math.max(minHoldMs, targetElapsedMs - nowElapsed);
  await sleep(remaining);
}

async function setChapter(page, badge, title) {
  await page.evaluate(
    ({ b, t }) => {
      if (typeof window.__setCkbHud === "function") {
        window.__setCkbHud(b, t);
      }
    },
    { b: badge, t: title }
  );
}

const HUD_INIT_SCRIPT = () => {
  const ensureHud = () => {
    let hud = document.getElementById("__ckb_demo_hud");
    if (!hud && document.body) {
      hud = document.createElement("div");
      hud.id = "__ckb_demo_hud";
      Object.assign(hud.style, {
        position: "fixed",
        top: "12px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        pointerEvents: "none",
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "7px 16px",
        borderRadius: "9999px",
        background: "rgba(15, 23, 42, 0.88)",
        color: "#f8fafc",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
        fontSize: "13px",
        fontWeight: "500",
        letterSpacing: "0.01em",
        boxShadow: "0 8px 24px rgba(15, 23, 42, 0.22)",
        border: "1px solid rgba(148, 163, 184, 0.28)",
        backdropFilter: "blur(8px)",
        transition: "opacity 180ms ease",
      });
      const pill = document.createElement("span");
      pill.id = "__ckb_demo_badge";
      Object.assign(pill.style, {
        padding: "2px 8px",
        borderRadius: "9999px",
        background: "rgba(56, 189, 248, 0.2)",
        color: "#7dd3fc",
        fontWeight: "700",
        fontSize: "11px",
      });
      const label = document.createElement("span");
      label.id = "__ckb_demo_title";
      hud.appendChild(pill);
      hud.appendChild(label);
      document.body.appendChild(hud);
    }
    return hud;
  };

  window.__hudState = window.__hudState || {
    badge: "1/5",
    title: "Multi-Provider Model Allowlist & Grounded RAG",
  };

  window.__setCkbHud = (badge, title) => {
    window.__hudState = { badge, title };
    const hud = ensureHud();
    if (!hud) return;
    const b = document.getElementById("__ckb_demo_badge");
    const t = document.getElementById("__ckb_demo_title");
    if (b) b.textContent = badge;
    if (t) t.textContent = title;
  };

  const sync = () => {
    if (window.__hudState) {
      window.__setCkbHud(window.__hudState.badge, window.__hudState.title);
    }
  };
  window.addEventListener("DOMContentLoaded", sync);
  setInterval(sync, 400);

  // Subtle click ripple for clarity in GIF
  window.addEventListener(
    "click",
    (ev) => {
      if (!document.body) return;
      const ring = document.createElement("div");
      Object.assign(ring.style, {
        position: "fixed",
        left: `${ev.clientX - 14}px`,
        top: `${ev.clientY - 14}px`,
        width: "28px",
        height: "28px",
        borderRadius: "9999px",
        border: "2.5px solid #0284c7",
        background: "rgba(56, 189, 248, 0.22)",
        pointerEvents: "none",
        zIndex: "2147483646",
        transform: "scale(0.5)",
        opacity: "1",
        transition: "transform 420ms ease-out, opacity 420ms ease-out",
      });
      document.body.appendChild(ring);
      requestAnimationFrame(() => {
        ring.style.transform = "scale(1.65)";
        ring.style.opacity = "0";
      });
      setTimeout(() => ring.remove(), 460);
    },
    true
  );
};

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  rmSync(VIDEO_TMP_DIR, { recursive: true, force: true });
  mkdirSync(VIDEO_TMP_DIR, { recursive: true });

  const adminAuth = await loginCredentials(
    requireEnv("CKB_ADMIN_USERNAME"),
    requireEnv("CKB_ADMIN_PASSWORD")
  );
  const aliceAuth = await loginCredentials("alice", requireEnv("CKB_ALICE_PASSWORD"));
  const bobAuth = await loginCredentials("bob", requireEnv("CKB_BOB_PASSWORD"));

  // Configure realistic distinct TTFT latency profiles across all 3 mock providers:
  //   alpha (Self-Hosted OpenAI): ~65ms TTFT
  //   beta  (LiteLLM Gateway):    ~185ms TTFT
  //   claude (Claude Official):   ~320ms TTFT
  await mockAdmin(MOCK_A_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_B_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_C_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_A_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 55, ttftJitterMs: 25, chunkIntervalMs: 12, chunks: 12 },
  });
  await mockAdmin(MOCK_B_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 165, ttftJitterMs: 40, chunkIntervalMs: 15, chunks: 12 },
  });
  await mockAdmin(MOCK_C_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 295, ttftJitterMs: 55, chunkIntervalMs: 18, chunks: 14 },
  });

  // Enable dual-track allowlist on R&D: Self-Hosted OpenAI + LiteLLM + Claude Official API
  await apiJson("/workspace/rd/update", {
    method: "POST",
    token: adminAuth.token,
    json: {
      allowedModels: [
        { provider: "generic-openai", model: "ckb-alpha" },
        { provider: "litellm", model: "ckb-beta" },
        { provider: "anthropic", model: "claude-sonnet-4-6" },
        { provider: "anthropic", model: "claude-opus-4-6" },
      ],
    },
  });

  // Clean up any leftover threads from prior runs so sidebars stay spotless
  for (const [slug, auth] of [
    ["rd", aliceAuth],
    ["finance", bobAuth],
  ]) {
    const wsData = await apiJson(`/workspace/${slug}`, { token: auth.token }).catch(() => null);
    for (const th of wsData?.workspace?.threads || []) {
      if (th?.slug) {
        await apiJson(`/workspace/${slug}/thread/${th.slug}`, {
          method: "DELETE",
          token: auth.token,
        }).catch(() => {});
      }
    }
  }

  const browser = await chromium.launch({ headless: true });
  try {
    // =========================================================================
    // PART A: Capture 8 Crisp High-Resolution Static Screenshots (1600x1000)
    // =========================================================================

    // 1. en-replace-retrying.png (Admin hot-swaps API Specification.txt -> V2 with transient retry)
    {
      const { context, page } = await openAuthenticatedContext(browser, adminAuth);
      try {
        await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
        const wsLink = page.locator('a[href="/workspace/rd"]').first();
        await expect(wsLink).toBeVisible();
        await wsLink.locator('button[data-tooltip-id="upload-workspace"]').first().click({ force: true });

        await expect(
          page.getByText(/API Specification\.txt|rd-api-spec-v2-en\.txt/).first()
        ).toBeVisible({ timeout: 15_000 });
        const replaceInput = page.locator("input[data-replace-for]");
        const count = await replaceInput.count();
        let targetInput = null;
        for (let i = 0; i < count; i += 1) {
          const attr = (await replaceInput.nth(i).getAttribute("data-replace-for")) || "";
          if (/api-spec|api-specification/i.test(attr)) {
            targetInput = replaceInput.nth(i);
            break;
          }
        }
        if (!targetInput) {
          throw new Error("Could not find ReplaceDocumentButton input for API Specification.txt");
        }

        // Inject 1 transient 503 failure on embeddings so worker immediately enters Retrying (2/3)
        await mockAdmin(MOCK_A_URL, "/__faults", {
          method: "POST",
          json: { target: "embeddings", failNext: 1, status: 503 },
        });
        await targetInput.setInputFiles({
          name: "API Specification.txt",
          mimeType: "text/plain",
          buffer: readFileSync(V2_SPEC_PATH),
        });

        await expect(page.getByText(/Retrying \(2\/3\)/)).toBeVisible({ timeout: 20_000 });
        await saveShot(page, "en-replace-retrying.png");

        // Clear faults and wait for automatic retry to complete V2 indexing
        await mockAdmin(MOCK_A_URL, "/__faults", { method: "DELETE" });
        await expect
          .poll(
            async () => {
              const jobsRes = await apiJson("/workspace/rd/index-jobs", { token: adminAuth.token });
              const active = (jobsRes.jobs || []).filter((j) =>
                ["queued", "processing", "failed"].includes(j.status)
              );
              return active.length === 0;
            },
            { timeout: 45_000 }
          )
          .toBeTruthy();
      } finally {
        await context.close();
      }
    }

    // 2. en-model-picker.png + 3. en-sources-pages.png + 4. en-viewer-page2.png
    // + 5. en-tool-confirm.png + 6. en-call-logs.png (Alice in R&D)
    {
      const { context, page } = await openAuthenticatedContext(browser, aliceAuth);
      try {
        await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
        await expect(page.getByText("R&D").first()).toBeVisible();

        const pickerBtn = page.locator("button[aria-controls]").filter({ hasText: "ckb-alpha" }).first();
        await expect(pickerBtn).toBeVisible();
        await pickerBtn.click();

        const panel = page.locator('[role="group"]').filter({ hasText: "claude-sonnet-4-6" }).first();
        await expect(panel).toBeVisible();
        await saveShot(page, "en-model-picker.png");

        // Warm up ckb-beta once first so Model Observability has alpha + beta + claude
        await panel.getByRole("button", { name: /ckb-beta/ }).click();
        await sendPrompt(page, "Summarize the key requirements in the active API Specification.");
        await expect(page.getByText(/RDV2-2002/).first()).toBeVisible({ timeout: 30_000 });

        // Start a clean thread for the signature R&D On-Call Handbook screenshot on claude-sonnet-4-6
        await page.getByText("New Thread").first().click();
        await sleep(400);
        const pickerBtn2 = page.locator("button[aria-controls]").filter({ hasText: /ckb-/ }).first();
        await pickerBtn2.click();
        const panel2 = page.locator('[role="group"]').filter({ hasText: "claude-sonnet-4-6" }).first();
        await panel2.getByRole("button", { name: /claude-sonnet-4-6/ }).click();

        await sendPrompt(page, "What is the weekly handoff passphrase in the R&D On-Call Handbook?");
        await expect(page.getByText(/RD-7731/).last()).toBeVisible({ timeout: 30_000 });

        const sourcesBtn = page.getByRole("button", { name: /Sources/i }).last();
        await expect(sourcesBtn).toBeVisible();
        await sourcesBtn.click();
        await expect(page.getByText("R&D On-Call Handbook.pdf").last()).toBeVisible();
        await sleep(300);
        await saveShot(page, "en-sources-pages.png");

        await page.getByText("R&D On-Call Handbook.pdf").last().click();
        const showInDocBtn = page.getByRole("button", { name: "Show in document" }).first();
        await expect(showInDocBtn).toBeVisible();
        await showInDocBtn.click();

        const viewerDialog = page.getByRole("dialog");
        await expect(viewerDialog).toBeVisible();
        await expect(viewerDialog.getByText(/cited passage highlighted/i)).toBeVisible();
        await expect(viewerDialog.locator("mark").first()).toBeVisible();
        await sleep(250);
        await saveShot(page, "en-viewer-page2.png");

        await page.keyboard.press("Escape");
        await expect(viewerDialog).toHaveCount(0);
        // Close underlying citation chunk modal cleanly via fresh navigation
        await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });

        // Start clean thread for MCP write approval screenshot
        await page.getByText("New Thread").first().click();
        await sleep(400);
        await sendPrompt(
          page,
          "@agent Please add a comment to TKT-RD-1042: Escalated to on-call lead per R&D handbook."
        );
        const approvalDialog = page.getByRole("alertdialog");
        await expect(approvalDialog).toBeVisible({ timeout: 30_000 });
        await expect(approvalDialog).toContainText(/ticket_comment/);
        await sleep(250);
        await saveShot(page, "en-tool-confirm.png");

        await approvalDialog.getByRole("button", { name: "Approve" }).click();
        await expect(page.getByText(/Tool call was approved/i).last()).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText("Succeeded").last()).toBeVisible({ timeout: 30_000 });

        await page.goto("/tool-call-logs", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { name: "Tool call history" })).toBeVisible();
        const firstRow = page.locator("tbody tr").first();
        await expect(firstRow).toContainText("ticket_comment");
        await firstRow.locator("button").first().click();
        await expect(page.getByText("The user confirmed this call before it ran.")).toBeVisible();
        await sleep(250);
        await saveShot(page, "en-call-logs.png");
      } finally {
        await context.close();
      }
    }

    // 7. en-cross-dept.png (Bob in Finance asks an R&D question -> zero R&D context)
    {
      const { context, page } = await openAuthenticatedContext(browser, bobAuth);
      try {
        await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
        await expect(page.getByText("Finance").first()).toBeVisible();
        await sendPrompt(page, "What is the weekly handoff passphrase in the R&D On-Call Handbook?");
        await expect(page.getByText(/FIN-4402/).last()).toBeVisible({ timeout: 30_000 });
        await sleep(300);
        await saveShot(page, "en-cross-dept.png");
      } finally {
        await context.close();
      }
    }

    // 8. en-model-stats.png (Admin Model Observability showing all 3 providers)
    {
      const { context, page } = await openAuthenticatedContext(browser, adminAuth);
      try {
        await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { name: "Model Observability" })).toBeVisible();
        await expect(page.getByText("Total Model Calls")).toBeVisible();
        await expect(page.getByText("ckb-alpha").first()).toBeVisible();
        await expect(page.getByText("ckb-beta").first()).toBeVisible();
        await expect(page.getByText("claude-sonnet-4-6").first()).toBeVisible();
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
        await sleep(500);
        await saveShot(page, "en-model-stats.png");
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // PART B: Record 60-90s Continuous HD Live Walkthrough Video (1280x800)
    // =========================================================================
    console.log("[video] starting continuous 5-act walkthrough recording...");
    const videoContext = await browser.newContext({
      baseURL: BASE_URL,
      locale: "en-US",
      viewport: { width: 1280, height: 800 },
      recordVideo: {
        dir: VIDEO_TMP_DIR,
        size: { width: 1280, height: 800 },
      },
    });
    await videoContext.addInitScript(HUD_INIT_SCRIPT);

    const vPage = await videoContext.newPage();
    const videoStartMs = Date.now();

    // Act 1 (0s -> 16s): Multi-Provider Model Allowlist & Grounded RAG
    await vPage.goto("/", { waitUntil: "domcontentloaded" });
    await applyAuth(vPage, aliceAuth);
    await vPage.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
    await setChapter(vPage, "1/5", "Multi-Provider Model Allowlist & Grounded Department RAG");
    await expect(vPage.getByText("R&D").first()).toBeVisible();
    await vPage.getByText("New Thread").first().click();
    await sleep(900);

    const vPicker = vPage.locator("button[aria-controls]").filter({ hasText: /ckb-|claude-/ }).first();
    await vPicker.click();
    const vPanel = vPage.locator('[role="group"]').filter({ hasText: "claude-sonnet-4-6" }).first();
    await expect(vPanel).toBeVisible();
    await sleep(1800);
    await vPanel.getByRole("button", { name: /claude-sonnet-4-6/ }).click();
    await sleep(600);

    await sendPrompt(
      vPage,
      "What is the weekly handoff passphrase in the R&D On-Call Handbook?",
      { typeDelayMs: 22 }
    );
    await expect(vPage.getByText(/RD-7731/).last()).toBeVisible({ timeout: 30_000 });
    await paceTo(videoStartMs, 16_000, 1500);

    // Act 2 (16s -> 31s): Page-Level Citations & Highlighted Source Viewer
    await setChapter(vPage, "2/5", "Page-Level PDF Citations & Highlighted Source Viewer");
    const vSourcesBtn = vPage.getByRole("button", { name: /Sources/i }).last();
    await vSourcesBtn.click();
    await expect(vPage.getByText("R&D On-Call Handbook.pdf").last()).toBeVisible();
    await sleep(1400);
    await vPage.getByText("R&D On-Call Handbook.pdf").last().click();
    const vShowBtn = vPage.getByRole("button", { name: "Show in document" }).first();
    await expect(vShowBtn).toBeVisible();
    await sleep(900);
    await vShowBtn.click();

    const vDialog = vPage.getByRole("dialog");
    await expect(vDialog).toBeVisible();
    await expect(vDialog.locator("mark").first()).toBeVisible();
    await paceTo(videoStartMs, 29_500, 3000);
    await vPage.keyboard.press("Escape");
    await expect(vDialog).toHaveCount(0);
    await vPage.keyboard.press("Escape");
    await vPage.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
    await paceTo(videoStartMs, 31_000, 600);

    // Act 3 (31s -> 49s): Per-Employee MCP Write Approval & Redacted Audit Log
    await setChapter(vPage, "3/5", "Human-in-the-Loop MCP Write Approval & Redacted Audit Trail");
    await vPage.getByText("New Thread").first().click();
    await sleep(600);
    await sendPrompt(
      vPage,
      "@agent Please add a comment to TKT-RD-1042: Rollback verified after shift handoff.",
      { typeDelayMs: 20 }
    );
    const vApproval = vPage.getByRole("alertdialog");
    await expect(vApproval).toBeVisible({ timeout: 30_000 });
    await sleep(2400);
    await vApproval.getByRole("button", { name: "Approve" }).click();
    await expect(vPage.getByText("Succeeded").last()).toBeVisible({ timeout: 30_000 });
    await sleep(1200);

    await vPage.goto("/tool-call-logs", { waitUntil: "domcontentloaded" });
    await setChapter(vPage, "3/5", "Human-in-the-Loop MCP Write Approval & Redacted Audit Trail");
    await expect(vPage.getByRole("heading", { name: "Tool call history" })).toBeVisible();
    await vPage.locator("tbody tr").first().locator("button").first().click();
    await expect(vPage.getByText("The user confirmed this call before it ran.")).toBeVisible();
    await paceTo(videoStartMs, 49_000, 2500);

    // Act 4 (49s -> 61s): Pre-Retrieval Cross-Department Isolation (Bob in Finance)
    await applyAuth(vPage, bobAuth);
    await vPage.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
    await setChapter(vPage, "4/5", "Pre-Retrieval Cross-Department Isolation (Zero R&D Leakage)");
    await expect(vPage.getByText("Finance").first()).toBeVisible();
    await vPage.getByText("New Thread").first().click();
    await sleep(700);
    await sendPrompt(
      vPage,
      "What is the R&D weekly handoff passphrase?",
      { typeDelayMs: 24 }
    );
    await expect(vPage.getByText(/FIN-4402/).last()).toBeVisible({ timeout: 30_000 });
    await sleep(2200);
    await vPage.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
    await setChapter(vPage, "4/5", "Pre-Retrieval Cross-Department Isolation (Direct URL Blocked)");
    await expect(vPage.getByText(/Workspace not found/i)).toBeVisible({ timeout: 10_000 });
    await paceTo(videoStartMs, 61_000, 1800);

    // Act 5 (61s -> 74s): Admin Model Observability (TTFT p50 / p95 / p99)
    await applyAuth(vPage, adminAuth);
    await vPage.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
    await setChapter(vPage, "5/5", "Admin Model Observability · Streaming TTFT p50 / p95 / p99");
    await expect(vPage.getByRole("heading", { name: "Model Observability" })).toBeVisible();
    await expect(vPage.getByText("claude-sonnet-4-6").first()).toBeVisible();
    await paceTo(videoStartMs, 74_000, 3500);

    const totalSec = ((Date.now() - videoStartMs) / 1000).toFixed(1);
    console.log(`[video] closing recording context at ${totalSec}s...`);
    await videoContext.close();

    const files = readdirSync(VIDEO_TMP_DIR).filter((f) => f.endsWith(".webm"));
    if (!files.length) {
      throw new Error("No .webm video produced in VIDEO_TMP_DIR");
    }
    const webmTarget = path.join(VIDEO_TMP_DIR, "demo-walkthrough.webm");
    renameSync(path.join(VIDEO_TMP_DIR, files[0]), webmTarget);
    console.log(`[video] saved raw recording -> ${webmTarget}`);
  } finally {
    await mockAdmin(MOCK_A_URL, "/__latency", { method: "DELETE" }).catch(() => {});
    await mockAdmin(MOCK_B_URL, "/__latency", { method: "DELETE" }).catch(() => {});
    await mockAdmin(MOCK_C_URL, "/__latency", { method: "DELETE" }).catch(() => {});
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
