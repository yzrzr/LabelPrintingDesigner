import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Chrome only (requirements: Windows touch all-in-one running Chrome).
// Main viewport 1920×950 = 1920×1080 screen at 100 % scaling minus Chrome's tab/address bars; 1280×720 is the lower bound.
const chrome = { browserName: 'chromium' as const, channel: 'chrome', deviceScaleFactor: 1 };

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chrome-1920x950', testIgnore: /touch\.spec/, use: { ...chrome, viewport: { width: 1920, height: 950 } } },
    { name: 'chrome-1280x720', testMatch: /(layout|smoke)\.spec/, use: { ...chrome, viewport: { width: 1280, height: 720 } } },
    { name: 'chrome-touch-1920x950', testMatch: /touch\.spec/, use: { ...chrome, viewport: { width: 1920, height: 950 }, hasTouch: true } },
  ],
  webServer: [
    { command: 'pnpm --filter playground exec vite --host 127.0.0.1 --port 5173 --strictPort', url: 'http://127.0.0.1:5173/', reuseExistingServer: !process.env.CI, timeout: 60_000 },
    {
      command: 'pnpm --filter host-demo exec vite --host 127.0.0.1 --port 5174 --strictPort',
      url: 'http://127.0.0.1:5174/',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: { VITE_HOST_TOKEN: 'dev-token' },
    },
    // examples/host-backend needs go/ (the Go SDK) checked out next to web/.
    {
      command: `go run . -addr 127.0.0.1:8090 -data "${join(tmpdir(), 'labelkit-host-backend-e2e')}"`,
      cwd: '../examples/host-backend',
      env: { GOTOOLCHAIN: process.env.CI ? 'local' : 'auto', HOST_TOKEN: 'dev-token' },
      url: 'http://127.0.0.1:8090/api/health',
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
    },
  ],
});
