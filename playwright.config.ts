import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
    testDir: './e2e/playwright',
    globalSetup: './e2e/playwright/global-setup.ts',
    fullyParallel: false,
    workers: process.env.CI ? 2 : 4,
    use: {
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
