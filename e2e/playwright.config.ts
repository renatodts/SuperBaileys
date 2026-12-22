import { defineConfig, devices } from '@playwright/test';

// Started by run.mjs, which provides E2E_BASE_URL and E2E_SEED (10-chat-voice-deals S3).
// Under CI (the `e2e` job of ci.yml, AD-040): one retry, traces of failed attempts, GitHub
// annotations and a JSON report that ci-summary.mjs reads for flaky tests. Locally nothing changes.
const ci = !!process.env.CI;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: ci ? 1 : 0,
  reporter: ci
    ? [['list'], ['github'], ['json', { outputFile: './.results/report.json' }]]
    : [['list']],
  outputDir: './.results',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    // the panel follows the browser until somebody picks a language (65-i18n-web); english.spec.ts
    // reads it in English
    locale: 'pt-BR',
    trace: ci ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    permissions: ['microphone'],
    launchOptions: {
      // A fake microphone, so voice notes can be recorded headless (criterion 18).
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    },
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
});
