import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:4173';

export default defineConfig({
  testDir: './tests',
  testIgnore: '**/live.spec.js',
  use: {
    baseURL: origin,
    browserName: 'chromium',
    serviceWorkers: 'block',
  },
  webServer: {
    command: 'node tests/serve.mjs',
    url: origin,
  },
});
