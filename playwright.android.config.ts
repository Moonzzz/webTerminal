import { randomBytes, randomInt } from 'node:crypto';
import { defineConfig } from '@playwright/test';
import { checkDevice } from './e2e/android-device';
import desktop from './playwright.config';

checkDevice();

// The Playwright worker inherits the same ephemeral credentials as the runtime server.
const env = process.env;
env.WEBTERMINAL_ANDROID_LOGIN ??= randomBytes(18).toString('hex');
env.WEBTERMINAL_ANDROID_SSH ??= Array.from({ length: 12 }, () =>
  String.fromCharCode(97 + randomInt(26)),
).join('');
const runtime = desktop.webServer!;
if (Array.isArray(runtime)) throw new Error('Expected one E2E runtime server.');

export default defineConfig({
  ...desktop,
  timeout: 120_000,
  outputDir: 'test-results/android',
  projects: [{ name: 'android-chrome', testMatch: '**/*.android.ts' }],
  use: { ...desktop.use, trace: 'off' },
  webServer: {
    ...runtime,
    env: {
      ...runtime.env,
      WEBTERMINAL_AUTH_USERNAME: 'android-e2e',
      WEBTERMINAL_AUTH_PASSWORD: env.WEBTERMINAL_ANDROID_LOGIN,
      WEBTERMINAL_AUTH_SECRET: randomBytes(32).toString('hex'),
      WEBTERMINAL_E2E_SSH_HOST: '127.0.0.1',
      WEBTERMINAL_E2E_SSH_USERNAME: 'mobile-e2e',
      WEBTERMINAL_E2E_SSH_PASSWORD: env.WEBTERMINAL_ANDROID_SSH,
    },
  },
});
