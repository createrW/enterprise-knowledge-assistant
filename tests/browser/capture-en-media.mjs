// Capture updated English UI screenshots (1600x1000) and 3 dedicated role-based,
// slow-paced HD walkthrough videos (1440x900 WebM -> H.264 MP4) with smooth
// animated chapter transition cards.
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

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function clearThreads(slug, auth) {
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

async function glideAndClick(page, locator) {
  await expect(locator).toBeVisible({ timeout: 15_000 });
  const box = await locator.boundingBox();
  if (box) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy, { steps: 20 });
    await sleep(380);
    await page.mouse.click(cx, cy);
  } else {
    await locator.click();
  }
}

async function typeAndSubmitQuestion(page, text, { delayMs = 46, preEnterPauseMs = 850 } = {}) {
  const input = page.locator("#primary-prompt-input");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await glideAndClick(page, input);
  await input.fill("");
  if (delayMs > 0) {
    await input.pressSequentially(text, { delay: delayMs });
  } else {
    await input.fill(text);
  }
  await sleep(preEnterPauseMs);
  await input.press("Enter");
}

async function saveShot(page, filename) {
  await page.screenshot({ path: path.join(OUT_DIR, filename), fullPage: false });
  console.log(`[shot] saved ${filename}`);
}

// Smooth animated transition card + visible pointer & click ripple for videos
const VIDEO_OVERLAY_SCRIPT = () => {
  const ensureOverlay = () => {
    if (!document.body) return null;
    let cursor = document.getElementById("__ckb_cursor");
    if (!cursor) {
      cursor = document.createElement("div");
      cursor.id = "__ckb_cursor";
      Object.assign(cursor.style, {
        position: "fixed",
        left: "-40px",
        top: "-40px",
        width: "16px",
        height: "16px",
        borderRadius: "9999px",
        background: "rgba(14, 165, 233, 0.88)",
        border: "2.5px solid #ffffff",
        boxShadow: "0 4px 12px rgba(15, 23, 42, 0.32)",
        pointerEvents: "none",
        zIndex: "2147483645",
        transform: "translate(-50%, -50%)",
        transition: "transform 90ms ease",
      });
      document.body.appendChild(cursor);
    }

    let card = document.getElementById("__ckb_scene_card");
    if (!card) {
      card = document.createElement("div");
      card.id = "__ckb_scene_card";
      Object.assign(card.style, {
        position: "fixed",
        inset: "0",
        zIndex: "2147483647",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background:
          "radial-gradient(circle at 20% 20%, rgba(56, 189, 248, 0.14), transparent 45%), linear-gradient(135deg, #0f172a 0%, #1e293b 100%)",
        opacity: "0",
        pointerEvents: "none",
        transition: "opacity 320ms cubic-bezier(0.22, 1, 0.36, 1)",
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif",
      });
      card.innerHTML = `
        <div id="__ckb_scene_inner" style="max-width: 760px; padding: 44px 52px; border-radius: 24px; background: rgba(15, 23, 42, 0.72); border: 1px solid rgba(148, 163, 184, 0.22); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42); transform: translateY(12px); transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1);">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 16px;">
            <span id="__ckb_scene_role" style="padding: 4px 12px; border-radius: 9999px; background: rgba(56, 189, 248, 0.18); color: #7dd3fc; font-size: 12px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;"></span>
            <span id="__ckb_scene_step" style="padding: 4px 10px; border-radius: 9999px; background: rgba(148, 163, 184, 0.16); color: #cbd5e1; font-size: 12px; font-weight: 600;"></span>
          </div>
          <div id="__ckb_scene_title" style="color: #f8fafc; font-size: 30px; font-weight: 700; line-height: 1.28; margin-bottom: 12px; letter-spacing: -0.01em;"></div>
          <div id="__ckb_scene_sub" style="color: #94a3b8; font-size: 16px; line-height: 1.55;"></div>
        </div>
      `;
      document.body.appendChild(card);
    }
    return card;
  };

  window.addEventListener(
    "mousemove",
    (ev) => {
      ensureOverlay();
      const c = document.getElementById("__ckb_cursor");
      if (c) {
        c.style.left = `${ev.clientX}px`;
        c.style.top = `${ev.clientY}px`;
      }
    },
    true
  );

  window.addEventListener(
    "click",
    (ev) => {
      if (!document.body) return;
      const ring = document.createElement("div");
      Object.assign(ring.style, {
        position: "fixed",
        left: `${ev.clientX - 16}px`,
        top: `${ev.clientY - 16}px`,
        width: "32px",
        height: "32px",
        borderRadius: "9999px",
        border: "2.5px solid #0284c7",
        background: "rgba(56, 189, 248, 0.25)",
        pointerEvents: "none",
        zIndex: "2147483646",
        transform: "scale(0.45)",
        opacity: "1",
        transition: "transform 460ms ease-out, opacity 460ms ease-out",
      });
      document.body.appendChild(ring);
      requestAnimationFrame(() => {
        ring.style.transform = "scale(1.75)";
        ring.style.opacity = "0";
      });
      setTimeout(() => ring.remove(), 500);
    },
    true
  );

  window.__cardState = window.__cardState || null;

  const applyCardState = () => {
    const card = ensureOverlay();
    if (!card) return;
    const inner = document.getElementById("__ckb_scene_inner");
    const st = window.__cardState;
    if (st && st.visible) {
      document.getElementById("__ckb_scene_role").textContent = st.role;
      document.getElementById("__ckb_scene_step").textContent = st.step;
      document.getElementById("__ckb_scene_title").textContent = st.title;
      document.getElementById("__ckb_scene_sub").textContent = st.subtitle;
      card.style.opacity = "1";
      if (inner) inner.style.transform = "translateY(0)";
    } else {
      card.style.opacity = "0";
      if (inner) inner.style.transform = "translateY(12px)";
    }
  };

  window.__showSceneCard = (payload) => {
    window.__cardState = { ...payload, visible: true };
    applyCardState();
  };
  window.__hideSceneCard = () => {
    if (window.__cardState) window.__cardState.visible = false;
    applyCardState();
  };

  window.addEventListener("DOMContentLoaded", applyCardState);
  setInterval(applyCardState, 250);
};

async function showSceneCard(page, { role, step, title, subtitle }) {
  await page.evaluate((p) => window.__showSceneCard?.(p), {
    role,
    step,
    title,
    subtitle,
  });
}

async function hideSceneCard(page) {
  await page.evaluate(() => window.__hideSceneCard?.());
  await sleep(420);
}

async function openVideoSession(browser, subdirName, auth, initialCard = null) {
  const dir = path.join(VIDEO_TMP_DIR, subdirName);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    baseURL: BASE_URL,
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
    recordVideo: {
      dir,
      size: { width: 1440, height: 900 },
    },
  });
  await context.addInitScript(
    ({ user, token, card }) => {
      window.localStorage.setItem("anythingllm_user", JSON.stringify(user));
      window.localStorage.setItem("anythingllm_authToken", token);
      window.localStorage.setItem("anythingllm_authTimestamp", String(Date.now()));
      window.localStorage.setItem("i18nextLng", "en");
      if (card) {
        window.__cardState = { ...card, visible: true };
      }
    },
    { ...auth, card: initialCard }
  );
  await context.addInitScript(VIDEO_OVERLAY_SCRIPT);
  const page = await context.newPage();
  return {
    context,
    page,
    async finalize(outWebmName) {
      await context.close();
      const files = readdirSync(dir).filter((f) => f.endsWith(".webm"));
      if (!files.length) throw new Error(`No .webm recorded in ${dir}`);
      const dst = path.join(VIDEO_TMP_DIR, outWebmName);
      renameSync(path.join(dir, files[0]), dst);
      console.log(`[video] saved ${outWebmName}`);
    },
  };
}

async function openShotSession(browser, auth) {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    locale: "en-US",
    viewport: { width: 1600, height: 1000 },
  });
  await context.addInitScript(({ user, token }) => {
    window.localStorage.setItem("anythingllm_user", JSON.stringify(user));
    window.localStorage.setItem("anythingllm_authToken", token);
    window.localStorage.setItem("anythingllm_authTimestamp", String(Date.now()));
    window.localStorage.setItem("i18nextLng", "en");
  }, auth);
  const page = await context.newPage();
  return { context, page };
}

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

  // Smooth, readable streaming cadence + distinct realistic TTFT profiles across all 3 providers
  await mockAdmin(MOCK_A_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_B_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_C_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_A_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 65, ttftJitterMs: 20, chunkIntervalMs: 26, chunks: 16 },
  });
  await mockAdmin(MOCK_B_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 175, ttftJitterMs: 35, chunkIntervalMs: 26, chunks: 16 },
  });
  await mockAdmin(MOCK_C_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 290, ttftJitterMs: 45, chunkIntervalMs: 30, chunks: 18 },
  });

  // Configure R&D allowlist with Self-Hosted + Claude Sonnet 4.6 + Claude Opus 4.6 + LiteLLM
  await apiJson("/workspace/rd/update", {
    method: "POST",
    token: adminAuth.token,
    json: {
      allowedModels: [
        { provider: "generic-openai", model: "ckb-alpha" },
        { provider: "anthropic", model: "claude-sonnet-4-6" },
        { provider: "anthropic", model: "claude-opus-4-6" },
        { provider: "litellm", model: "ckb-beta" },
      ],
    },
  });

  // Ensure API Specification v2 is active cleanly (0 faults -> 0.0% error rate in Model Metrics!)
  {
    const ws = await apiJson("/workspace/rd", { token: adminAuth.token });
    const v1Doc = (ws?.workspace?.documents || []).find((d) =>
      /api-spec-v1|API-Specification/i.test(String(d.docpath || d.filename || ""))
    );
    if (v1Doc?.docpath && /v1/i.test(v1Doc.docpath)) {
      const form = new FormData();
      form.append(
        "file",
        new Blob([readFileSync(V2_SPEC_PATH)], { type: "text/plain" }),
        "API Specification.txt"
      );
      form.append("docpath", v1Doc.docpath);
      await fetch(`${BASE_URL}/api/workspace/rd/replace-document`, {
        method: "POST",
        headers: { authorization: `Bearer ${adminAuth.token}` },
        body: form,
      });
      await expect
        .poll(
          async () => {
            const jobsRes = await apiJson("/workspace/rd/index-jobs", { token: adminAuth.token });
            return (jobsRes.jobs || []).every(
              (j) => !["queued", "processing"].includes(j.status)
            );
          },
          { timeout: 30_000 }
        )
        .toBeTruthy();
    }
  }

  await clearThreads("rd", aliceAuth);
  await clearThreads("finance", bobAuth);

  const browser = await chromium.launch({ headless: true });
  try {
    // =========================================================================
    // VIDEO 1: R&D Engineer (alice) — Model Pills, Auto Skills & Clean Markdown
    // =========================================================================
    {
      const session = await openVideoSession(browser, "user-rd", aliceAuth);
      const { page } = session;
      await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
      await showSceneCard(page, {
        role: "Role 01 · R&D Engineer",
        step: "Step 1 of 2",
        title: "1. Top-Bar Model Selection & Plain-Text Q&A",
        subtitle:
          "Pick an allowlisted model directly from the top-left bar, ask in plain text, and watch workspace skills load automatically.",
      });
      await expect(page.getByTestId("workspace-model-pills")).toBeVisible({ timeout: 15_000 });
      await sleep(2300);
      await hideSceneCard(page);

      // Pause so viewer takes in the clean UI & horizontal model pills
      await sleep(1600);

      const sonnetPill = page
        .getByTestId("workspace-model-pills")
        .locator('button[data-model-id="claude-sonnet-4-6"]');
      await glideAndClick(page, sonnetPill);
      await expect(sonnetPill).toHaveAttribute("aria-pressed", "true");
      await sleep(1200);

      await typeAndSubmitQuestion(
        page,
        "What are the R&D on-call handoff rules and Sev-1 escalation SLAs?",
        { delayMs: 46, preEnterPauseMs: 900 }
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: oncall-runbook loaded"
      );
      await expect(
        page.getByRole("heading", { name: "R&D On-Call Handoff & Escalation Protocol" }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Sev-2 \(Major\)/).last()).toBeVisible({ timeout: 20_000 });
      await sleep(5000);

      // Step 2 transition card
      await showSceneCard(page, {
        role: "Role 01 · R&D Engineer",
        step: "Step 2 of 2",
        title: "2. Switch to Claude Opus 4.6 for API Spec Review",
        subtitle:
          "Switch models in one click — domain skills load on Enter and stream structured answers with zero approval popups.",
      });
      await page.getByText("New Thread").first().click();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(1000);
      const opusPill = page
        .getByTestId("workspace-model-pills")
        .locator('button[data-model-id="claude-opus-4-6"]');
      await glideAndClick(page, opusPill);
      await expect(opusPill).toHaveAttribute("aria-pressed", "true");
      await sleep(1100);

      await typeAndSubmitQuestion(
        page,
        "Summarize the active API Specification authentication and rate-limit rules.",
        { delayMs: 44, preEnterPauseMs: 900 }
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: api-governance loaded"
      );
      await expect(
        page.getByRole("heading", { name: /Internal API Specification/ }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Deprecation Window/).last()).toBeVisible({ timeout: 20_000 });
      await sleep(5000);

      await session.finalize("demo-user-rd.webm");
    }

    // =========================================================================
    // VIDEO 2: Finance Analyst (bob) — Department Q&A & Pre-Retrieval Isolation
    // =========================================================================
    {
      const session = await openVideoSession(browser, "role-finance", bobAuth);
      const { page } = session;
      await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
      await showSceneCard(page, {
        role: "Role 02 · Finance Analyst",
        step: "Step 1 of 2",
        title: "1. Department-Scoped Finance Policy Q&A",
        subtitle:
          "Finance members see only Finance & company-wide workspaces, bound to their department's approved model.",
      });
      await expect(page.getByTestId("workspace-model-pills")).toBeVisible({ timeout: 15_000 });
      await sleep(2300);
      await hideSceneCard(page);

      await sleep(1400);
      await typeAndSubmitQuestion(
        page,
        "What are the travel reimbursement pre-approval rules and filing deadlines?",
        { delayMs: 44, preEnterPauseMs: 900 }
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: finance-policy loaded"
      );
      await expect(
        page.getByRole("heading", { name: "Finance Travel Reimbursement & Budget Policy" }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/CFO sign-off/).last()).toBeVisible({ timeout: 20_000 });
      await sleep(4800);

      // Step 2: Cross-department isolation check
      await showSceneCard(page, {
        role: "Role 02 · Finance Analyst",
        step: "Step 2 of 2",
        title: "2. Pre-Retrieval Cross-Department Isolation",
        subtitle:
          "Asking an R&D question from Finance retrieves zero R&D records — namespace isolation runs before generation.",
      });
      await page.getByText("New Thread").first().click();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(1100);
      await typeAndSubmitQuestion(
        page,
        "What are the R&D on-call handoff rules and passphrase?",
        { delayMs: 45, preEnterPauseMs: 900 }
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: policy-guard loaded"
      );
      await expect(
        page.getByRole("heading", { name: "Department Scope Boundary" }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/cross-department access/).last()).toBeVisible({
        timeout: 20_000,
      });
      await sleep(5000);

      await session.finalize("demo-role-finance.webm");
    }

    // Warm up 1 LiteLLM (ckb-beta) call cleanly so Model Observability shows all 4 models at 0.0% error rate
    await apiJson("/workspace/rd/chat", {
      method: "POST",
      token: aliceAuth.token,
      json: {
        message: "Summarize the active API Specification.",
        mode: "chat",
        model: { provider: "litellm", model: "ckb-beta" },
      },
    });

    // =========================================================================
    // VIDEO 3: Platform Administrator (admin) — Observability & Governance
    // =========================================================================
    {
      const session = await openVideoSession(browser, "admin-ops", adminAuth);
      const { page } = session;
      await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
      await showSceneCard(page, {
        role: "Role 03 · Platform Administrator",
        step: "Step 1 of 2",
        title: "1. Multi-Model TTFT & Tail-Latency Observability",
        subtitle:
          "Monitor p50 / p95 / p99 streaming quantiles, error rates, and token volume across Self-Hosted & Claude endpoints.",
      });
      await expect(page.getByRole("heading", { name: "Model Observability" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText("claude-sonnet-4-6").first()).toBeVisible();
      await sleep(2400);
      await hideSceneCard(page);

      await sleep(5200);

      await showSceneCard(page, {
        role: "Role 03 · Platform Administrator",
        step: "Step 2 of 2",
        title: "2. Per-Department Model Allowlist Governance",
        subtitle:
          "Configure which Self-Hosted, LiteLLM, and Claude models each department is authorized to select.",
      });
      await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("workspace-model-pills")).toBeVisible();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(1200);
      const gearLink = page
        .getByTestId("workspace-model-pills")
        .locator('a[href*="/settings/chat-settings"]');
      await glideAndClick(page, gearLink);
      await expect(page.getByText(/claude-sonnet-4-6/).first()).toBeVisible({
        timeout: 15_000,
      });
      await sleep(4800);

      await session.finalize("demo-admin-ops.webm");
    }

    // =========================================================================
    // PART B: Capture Updated High-Res Static Screenshots (1600x1000)
    // =========================================================================
    await clearThreads("rd", aliceAuth);
    await clearThreads("finance", bobAuth);

    // 1. en-model-picker.png & 2. en-sources-pages.png (clean structured answer + skills badge)
    {
      const { context, page } = await openShotSession(browser, aliceAuth);
      try {
        await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("workspace-model-pills")).toBeVisible();
        await sleep(300);
        await saveShot(page, "en-model-picker.png");

        const sonnetPill = page
          .getByTestId("workspace-model-pills")
          .locator('button[data-model-id="claude-sonnet-4-6"]');
        await sonnetPill.click();
        await typeAndSubmitQuestion(
          page,
          "What are the R&D on-call handoff rules and Sev-1 escalation SLAs?",
          { delayMs: 0, preEnterPauseMs: 100 }
        );
        await expect(
          page.getByRole("heading", { name: "R&D On-Call Handoff & Escalation Protocol" }).last()
        ).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(/Sev-2 \(Major\)/).last()).toBeVisible({ timeout: 20_000 });
        await sleep(350);
        await saveShot(page, "en-sources-pages.png");
      } finally {
        await context.close();
      }
    }

    // 3. en-cross-dept.png (Bob clean scope boundary + skills badge)
    {
      const { context, page } = await openShotSession(browser, bobAuth);
      try {
        await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("workspace-model-pills")).toBeVisible();
        await typeAndSubmitQuestion(
          page,
          "What are the R&D on-call handoff rules and passphrase?",
          { delayMs: 0, preEnterPauseMs: 100 }
        );
        await expect(
          page.getByRole("heading", { name: "Department Scope Boundary" }).last()
        ).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(/cross-department access/).last()).toBeVisible({
          timeout: 20_000,
        });
        await sleep(350);
        await saveShot(page, "en-cross-dept.png");
      } finally {
        await context.close();
      }
    }

    // 4. en-model-stats.png (Admin Model Observability at 0.0% error rate across 4 models)
    {
      const { context, page } = await openShotSession(browser, adminAuth);
      try {
        await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { name: "Model Observability" })).toBeVisible();
        await expect(page.getByText("claude-opus-4-6").first()).toBeVisible();
        await expect
          .poll(
            async () => {
              const rects = page.locator(
                ".recharts-bar-rectangle path, .recharts-bar-rectangle rect"
              );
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
