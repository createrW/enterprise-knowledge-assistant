import { defineConfig } from "@playwright/test";

const BASE_URL = (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");

export default defineConfig({
  testDir: "./specs",
  testMatch: /.*\.spec\.mjs/,
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "/workspace/.research/_work/playwright-report" }],
  ],
  use: {
    baseURL: BASE_URL,
    locale: "zh-CN",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: "setup",
      testDir: ".",
      testMatch: /auth\.setup\.mjs/,
    },
    {
      name: "chromium",
      dependencies: ["setup"],
      use: {
        browserName: "chromium",
      },
    },
  ],
});
