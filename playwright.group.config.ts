import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT ?? 8799);
const browserPath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
const externalBaseURL = process.env.E2E_BASE_URL?.trim();

// The group suite loads the app relative to this base, so a deployment served
// under a path prefix works as long as it ends with a slash here.
const baseURL = externalBaseURL
  ? `${externalBaseURL.replace(/\/+$/u, '')}/`
  : `http://127.0.0.1:${port}/`;

export default defineConfig({
  testDir: './tests/e2e/group',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    launchOptions: {
      ...(browserPath ? { executablePath: browserPath } : {}),
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    },
  },
  ...(externalBaseURL
    ? {}
    : {
        webServer: {
          command: `npm run build && RENDEZVOUS_HOST=127.0.0.1 PORT=${port} MMMM_EVENTS_FILE=tests/fixtures/events.json npm start`,
          url: `http://127.0.0.1:${port}/health`,
          reuseExistingServer: false,
          timeout: 240_000,
        },
      }),
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
