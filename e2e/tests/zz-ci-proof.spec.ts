// Temporary (20-e2e-ci criterion 10): proves in CI that a red test fails the job and uploads
// e2e-results, and that a test passing only on the retry is reported as flaky. Reverted before merge.
import { expect, test } from '@playwright/test';

test('ci proof: always fails', async ({ page }) => {
  await page.goto('/login');
  expect(1, 'deliberate failure for the CI proof').toBe(2);
});

test('ci proof: fails only on the first attempt', async () => {
  expect(test.info().retry, 'deliberate first-attempt failure').toBeGreaterThan(0);
});
