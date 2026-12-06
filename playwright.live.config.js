import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/live.spec.js',
  use: {
    baseURL: 'http://127.0.0.1:8765',
    browserName: 'chromium',
  },
});
