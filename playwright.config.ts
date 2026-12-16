import { defineConfig, devices } from "@playwright/test";

const executablePath = process.env["CHROMIUM_PATH"];

/** CSP を含む本番相当のビルド結果に対して実行する。 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  forbidOnly: !!process.env["CI"],
  reporter: "list",
  use: {
    baseURL: "http://localhost:4173",
    // Service Worker が通信を代わりに受けると、模擬の応答に差し替えられない。pwa.spec.ts だけで有効にする
    serviceWorkers: "block",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    permissions: ["clipboard-read", "clipboard-write"],
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [
    { name: "pc", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    {
      name: "phone",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
      },
    },
  ],
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env["CI"],
  },
});
