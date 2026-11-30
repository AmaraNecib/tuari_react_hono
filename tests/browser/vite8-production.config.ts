import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  testDir: "../e2e",
  testMatch: "vite8-production-lazy-route.spec.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  reporter: "line",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:18437",
    channel: "msedge",
    trace: "off",
  },
})
