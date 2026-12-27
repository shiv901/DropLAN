import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  expect: {
    timeout: 8_000,
  },
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    acceptDownloads: true,
  },
  projects: [
    {
      name: 'mobile-chromium',
      testMatch: /(push-groups|csp-batch3)\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
      },
    },
    {
      name: 'mobile-webkit',
      testMatch: /(push-groups|csp-batch3)\.spec\.ts/,
      use: {
        ...devices['iPhone 13'],
      },
    },
    {
      name: 'electron-mac',
      testMatch: /mac-transfers\.spec\.ts/,
    },
    {
      name: 'security',
      testMatch: /security-batch.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
      },
    },
    {
      name: 'android-protocol',
      testMatch: /android-protocol\.spec\.ts/,
      use: {
        ...devices['Pixel 5'],
      },
    },
  ],
});
