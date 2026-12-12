import { randomUUID } from 'node:crypto';
import { defineConfig } from '@playwright/test';

const external = process.env.E2E_BASE_URL;
const baseURL = external ?? 'http://localhost:5178';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
  throw new Error('Browser tests require an isolated loopback deployment.');
}
process.env.NEXUS_E2E_RUN ??= randomUUID().replaceAll('-', '');
const run = process.env.NEXUS_E2E_RUN;
if (!/^[a-f0-9]{32}$/.test(run)) throw new Error('Invalid browser test run identifier.');
if (!external) process.env.NEXUS_E2E_DB ??= 'nexuschat_test_e2e_' + run;
export default defineConfig({
  testDir: './e2e', workers: 2, fullyParallel: true, timeout: 75_000,
  outputDir: 'test-results/' + run,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/' + run }]],
  use: { baseURL, actionTimeout: 10_000, navigationTimeout: 14_000, trace: 'retain-on-failure', screenshot: 'only-on-failure', browserName: 'chromium',
    ignoreHTTPSErrors: process.env.NEXUS_E2E_LOCAL_TLS === '1',
    viewport: { width: 1440, height: 900 } },
  ...(external ? {} : {
    globalTeardown: './e2e/cleanup.ts',
    webServer: {
      command: 'node ../scripts/e2e-server.mjs', url: baseURL + '/health/ready',
      timeout: 60_000, reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
      stdout: 'ignore', stderr: 'pipe',
    },
  }),
});
