import { defineConfig } from '@playwright/test';

// E2E_BASE=/Reflex-test/ tests the build exactly as GitHub Pages serves it.
const base = process.env.E2E_BASE ?? '/';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:4173${base}`,
    permissions: ['microphone', 'camera'],
    reducedMotion: 'reduce',
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required']
    }
  },
  webServer: { command: `npm run build -- --base=${base} && npx vite preview --port 4173 --strictPort --base=${base}`, url: `http://localhost:4173${base}`, reuseExistingServer: true, timeout: 120_000 }
});
