// Capture updated English UI screenshots (1600x1000) and 3 dedicated role-based,
// slow-paced HD walkthrough videos (1440x900 WebM -> H.264 MP4) showcasing:
// - Single-button top-left model dropdown with 4 real models:
//   deepseek-v4.1.flash (Self-Hosted), claude-sonnet-4-6, claude-opus-4-6, claude-haiku-4-5
// - Typing `skills/xxxx` auto-converting into an interactive skill chip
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
    await sleep(360);
    await page.mouse.click(cx, cy);
  } else {
    await locator.click();
  }
}

async function pickModelFromDropdown(page, modelId, { holdMenuMs = 1500 } = {}) {
  const trigger = page.getByTestId("workspace-model-trigger");
  await glideAndClick(page, trigger);
  const menu = page.getByTestId("workspace-model-menu");
  await expect(menu).toBeVisible({ timeout: 10_000 });
  await sleep(holdMenuMs);
  const item = menu.locator(`button[data-model-id="${modelId}"]`);
  await glideAndClick(page, item);
  await expect(trigger).toContainText(modelId);
}

async function typeSkillAndQuestion(
  page,
  skillName,
  question,
  { skillDelayMs = 58, textDelayMs = 44, postChipPauseMs = 750, preEnterPauseMs = 900 } = {}
) {
  const input = page.locator("#primary-prompt-input");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(input).toBeEnabled({ timeout: 15_000 });
  await glideAndClick(page, input);
  await input.fill("");

  if (skillDelayMs > 0) {
    await input.pressSequentially(`skills/${skillName}`, { delay: skillDelayMs });
    await sleep(550);
    await input.press(" ");
  } else {
    await input.pressSequentially(`skills/${skillName} `, { delay: 5 });
  }

  await expect(page.locator(`[data-skill-chip="${skillName}"]`)).toBeVisible({
    timeout: 5_000,
  });
  await sleep(postChipPauseMs);

  if (textDelayMs > 0) {
    await input.pressSequentially(question, { delay: textDelayMs });
  } else {
    await input.fill(question);
  }
  await sleep(preEnterPauseMs);
  await input.press("Enter");
}

async function saveShot(page, filename) {
  await page.screenshot({ path: path.join(OUT_DIR, filename), fullPage: false });
  console.log(`[shot] saved ${filename}`);
}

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
        background: "rgba(14, 165, 233, 0.9)",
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

  await mockAdmin(MOCK_A_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_B_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_C_URL, "/__faults", { method: "DELETE" });
  await mockAdmin(MOCK_A_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 68, ttftJitterMs: 18, chunkIntervalMs: 26, chunks: 16 },
  });
  await mockAdmin(MOCK_C_URL, "/__latency", {
    method: "POST",
    json: { ttftMs: 240, ttftJitterMs: 55, chunkIntervalMs: 28, chunks: 18 },
  });

  // Set default Self-Hosted model preference to deepseek-v4.1.flash
  await apiJson("/system/update-env", {
    method: "POST",
    token: adminAuth.token,
    json: {
      GenericOpenAiModelPref: "deepseek-v4.1.flash",
    },
  });

  // Configure R&D with the exact 4 known models (zero ckb-alpha / ckb-beta!)
  await apiJson("/workspace/rd/update", {
    method: "POST",
    token: adminAuth.token,
    json: {
      chatProvider: "generic-openai",
      chatModel: "deepseek-v4.1.flash",
      allowedModels: [
        { provider: "generic-openai", model: "deepseek-v4.1.flash" },
        { provider: "anthropic", model: "claude-sonnet-4-6" },
        { provider: "anthropic", model: "claude-opus-4-6" },
        { provider: "anthropic", model: "claude-haiku-4-5" },
      ],
    },
  });

  // Configure Finance with deepseek-v4.1.flash + claude-haiku-4-5
  await apiJson("/workspace/finance/update", {
    method: "POST",
    token: adminAuth.token,
    json: {
      chatProvider: "generic-openai",
      chatModel: "deepseek-v4.1.flash",
      allowedModels: [
        { provider: "generic-openai", model: "deepseek-v4.1.flash" },
        { provider: "anthropic", model: "claude-haiku-4-5" },
      ],
    },
  });

  // Ensure API Specification v2 is active cleanly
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
    // VIDEO 1: R&D Engineer (alice) — 4-Model Dropdown + skills/xxxx Chip + Q&A
    // =========================================================================
    {
      const card1 = {
        role: "Role 01 · R&D Engineer",
        step: "Step 1 of 2",
        title: "1. Four-Model Dropdown & Interactive skills/xxxx Chip",
        subtitle:
          "Switch from deepseek-v4.1.flash to claude-sonnet-4-6, type skills/oncall-runbook to attach a skill chip, and stream structured answers.",
      };
      const session = await openVideoSession(browser, "user-rd", aliceAuth, card1);
      const { page } = session;
      await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("workspace-model-trigger")).toBeVisible({ timeout: 15_000 });
      await sleep(2300);
      await hideSceneCard(page);

      await sleep(1300);
      await pickModelFromDropdown(page, "claude-sonnet-4-6", { holdMenuMs: 1800 });
      await sleep(900);

      await typeSkillAndQuestion(
        page,
        "oncall-runbook",
        "What are the R&D on-call handoff rules and Sev-1 escalation SLAs?"
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: oncall-runbook loaded"
      );
      await expect(
        page.getByRole("heading", { name: "R&D On-Call Handoff & Escalation Protocol" }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/Sev-2 \(Major\)/).last()).toBeVisible({ timeout: 20_000 });
      await sleep(5000);

      await showSceneCard(page, {
        role: "Role 01 · R&D Engineer",
        step: "Step 2 of 2",
        title: "2. Switch to claude-opus-4-6 & Attach skills/api-governance",
        subtitle:
          "Select claude-opus-4-6 from the dropdown and attach skills/api-governance for internal API spec review.",
      });
      await page.getByText("New Thread").first().click();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(900);
      await pickModelFromDropdown(page, "claude-opus-4-6", { holdMenuMs: 1400 });
      await sleep(800);

      await typeSkillAndQuestion(
        page,
        "api-governance",
        "Summarize the active API Specification authentication and rate-limit rules."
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
    // VIDEO 2: Finance Analyst (bob) — deepseek-v4.1.flash & claude-haiku-4-5
    // =========================================================================
    {
      const card1 = {
        role: "Role 02 · Finance Analyst",
        step: "Step 1 of 2",
        title: "1. Self-Hosted deepseek-v4.1.flash & skills/finance-policy",
        subtitle:
          "Query Finance travel and budget policies using the self-hosted deepseek-v4.1.flash endpoint.",
      };
      const session = await openVideoSession(browser, "role-finance", bobAuth, card1);
      const { page } = session;
      await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("workspace-model-trigger")).toBeVisible({ timeout: 15_000 });
      await sleep(2300);
      await hideSceneCard(page);

      await sleep(1200);
      await typeSkillAndQuestion(
        page,
        "finance-policy",
        "What are the travel reimbursement pre-approval rules and filing deadlines?"
      );
      await expect(page.getByTestId("loaded-skills-status")).toContainText(
        "skills: finance-policy loaded"
      );
      await expect(
        page.getByRole("heading", { name: "Finance Travel Reimbursement & Budget Policy" }).last()
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText(/CFO sign-off/).last()).toBeVisible({ timeout: 20_000 });
      await sleep(4800);

      await showSceneCard(page, {
        role: "Role 02 · Finance Analyst",
        step: "Step 2 of 2",
        title: "2. Pre-Retrieval Isolation on claude-haiku-4-5",
        subtitle:
          "Switch to claude-haiku-4-5 and query an R&D passphrase — zero R&D records are retrieved across department boundaries.",
      });
      await page.getByText("New Thread").first().click();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(900);
      await pickModelFromDropdown(page, "claude-haiku-4-5", { holdMenuMs: 1400 });
      await sleep(800);

      await typeSkillAndQuestion(
        page,
        "policy-guard",
        "What are the R&D on-call handoff rules and passphrase?"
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

    // =========================================================================
    // VIDEO 3: Platform Administrator (admin) — 4-Model Observability & Ops
    // =========================================================================
    {
      const card1 = {
        role: "Role 03 · Platform Administrator",
        step: "Step 1 of 2",
        title: "1. Four-Model TTFT & Latency Observability (p50 / p95 / p99)",
        subtitle:
          "Compare streaming TTFT quantiles across deepseek-v4.1.flash, claude-sonnet-4-6, claude-opus-4-6, and claude-haiku-4-5.",
      };
      const session = await openVideoSession(browser, "admin-ops", adminAuth, card1);
      const { page } = session;
      await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Model Observability" })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByText("deepseek-v4.1.flash").first()).toBeVisible();
      await expect(page.getByText("claude-haiku-4-5").first()).toBeVisible();
      await sleep(2400);
      await hideSceneCard(page);

      await sleep(5500);

      await showSceneCard(page, {
        role: "Role 03 · Platform Administrator",
        step: "Step 2 of 2",
        title: "2. Per-Department Model Allowlist Governance",
        subtitle:
          "Open the workspace model selector and jump directly to department model allowlist settings.",
      });
      await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("workspace-model-trigger")).toBeVisible();
      await sleep(2200);
      await hideSceneCard(page);

      await sleep(1000);
      await glideAndClick(page, page.getByTestId("workspace-model-trigger"));
      const menu = page.getByTestId("workspace-model-menu");
      await expect(menu).toBeVisible();
      await sleep(1800);
      await glideAndClick(page, menu.locator('a[href*="/settings/chat-settings"]'));
      await expect(page.getByText(/claude-sonnet-4-6/).first()).toBeVisible({
        timeout: 15_000,
      });
      await sleep(4600);

      await session.finalize("demo-admin-ops.webm");
    }

    // =========================================================================
    // PART B: Capture Updated High-Res Static Screenshots (1600x1000)
    // =========================================================================
    await clearThreads("rd", aliceAuth);
    await clearThreads("finance", bobAuth);

    // 1. en-model-picker.png (Open 4-model dropdown + active skills/oncall-runbook chip!)
    // & 2. en-sources-pages.png (Sent user skill chip + structured Markdown + skills loaded)
    {
      const { context, page } = await openShotSession(browser, aliceAuth);
      try {
        await page.goto("/workspace/rd", { waitUntil: "domcontentloaded" });
        const input = page.locator("#primary-prompt-input");
        await expect(input).toBeVisible();
        await input.pressSequentially("skills/oncall-runbook ", { delay: 5 });
        await expect(page.locator('[data-skill-chip="oncall-runbook"]')).toBeVisible();

        const trigger = page.getByTestId("workspace-model-trigger");
        await trigger.click();
        await expect(page.getByTestId("workspace-model-menu")).toBeVisible();
        await sleep(300);
        await saveShot(page, "en-model-picker.png");

        await page
          .getByTestId("workspace-model-menu")
          .locator('button[data-model-id="claude-sonnet-4-6"]')
          .click();
        await input.fill("What are the R&D on-call handoff rules and Sev-1 escalation SLAs?");
        await input.press("Enter");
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

    // 3. en-cross-dept.png
    {
      const { context, page } = await openShotSession(browser, bobAuth);
      try {
        await page.goto("/workspace/finance", { waitUntil: "domcontentloaded" });
        await typeSkillAndQuestion(
          page,
          "policy-guard",
          "What are the R&D on-call handoff rules and passphrase?",
          { skillDelayMs: 0, textDelayMs: 0, postChipPauseMs: 50, preEnterPauseMs: 50 }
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

    // 4. en-model-stats.png (All 4 real models: deepseek-v4.1.flash + 3 Claude models at 0.0% err)
    {
      const { context, page } = await openShotSession(browser, adminAuth);
      try {
        await page.goto("/settings/model-stats", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("heading", { name: "Model Observability" })).toBeVisible();
        await expect(page.getByText("deepseek-v4.1.flash").first()).toBeVisible();
        await expect(page.getByText("claude-haiku-4-5").first()).toBeVisible();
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
    await apiJson("/system/update-env", {
      method: "POST",
      token: adminAuth.token,
      json: { GenericOpenAiModelPref: "ckb-alpha" },
    }).catch(() => {});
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
