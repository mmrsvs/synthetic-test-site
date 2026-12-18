import { defineConfig } from '@playwright/test'

// Set BASE_URL to test a deployed site instead of the local server.
const deployed = process.env.BASE_URL

export default defineConfig({
  testDir: 'e2e',
  timeout: 120_000,
  fullyParallel: true,
  use: {
    baseURL: deployed ?? 'http://localhost:3101',
    channel: 'chrome',
    // Headless unless HEADLESS=false, so a test run never opens Chrome windows.
    headless: process.env.HEADLESS !== 'false',
    // The CLS score depends on the window height; the test thresholds assume this size.
    viewport: { width: 1280, height: 900 },
  },
  // Its own port, so it never meets `npm run dev` on 3100 or tests a server left running.
  webServer: deployed
    ? undefined
    : { command: 'node scripts/serve.mjs', env: { PORT: '3101' }, url: 'http://localhost:3101/', reuseExistingServer: false },
})
