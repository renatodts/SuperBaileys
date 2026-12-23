import { defineConfig, devices } from '@playwright/test';

// Started by run.mjs, which provides E2E_BASE_URL and E2E_SEED (10-chat-voice-deals S3).
// Under CI (the `e2e` job of ci.yml, AD-040): one retry, traces of failed attempts, GitHub
// annotations and JSON reports that ci-summary.mjs reads for flaky tests. Locally nothing changes.
const ci = !!process.env.CI;
// run.mjs runs each project in a process of its own, at the same time: one folder and report for each,
// because Playwright empties its output folder when it starts.
const project = process.env.E2E_PROJECT ?? 'all';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: ci ? 1 : 0,
  reporter: ci
    ? [['list'], ['github'], ['json', { outputFile: `./.results/${project}.json` }]]
    : [['list']],
  outputDir: `./.results/${project}`,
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
      // only what a phone does its own way; the rules behind a screen are the same at both sizes
      grep: /@phone/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
});
