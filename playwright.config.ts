import { defineConfig } from '@playwright/test';
import { loadTestEnvironment } from './tests/helpers/test-environment.mjs';
const env = loadTestEnvironment();
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  timeout: 60000,
  forbidOnly: true,
  use: {
    baseURL: env.APP_URL,
    headless: true,
    actionTimeout: 15000,
    // `reducedMotion` is deliberately NOT set here: the product honours that switch, so asking
    // for it everywhere would silence behaviour the suite is meant to read (the landing page
    // stops its lever rotation for a reader who asked for less motion). It is asked for on the
    // sign-in page alone, in `tests/helpers/mfa.ts`.
    channel: 'chrome',
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['junit', { outputFile: 'test-results/results.xml' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
});
