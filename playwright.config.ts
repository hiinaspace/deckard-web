import { defineConfig } from '@playwright/test';

const port = process.env.DECKARD_TEST_PORT ?? '4197';
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests',
  workers: 1,
  // Drawn in software (no GPU) the longer gesture tests take well over Playwright's default 30 s.
  // A passing test returns as soon as it is done, so this costs a fast machine nothing.
  timeout: 90_000,
  use: {
    viewport: { width: 1280, height: 800 },
    baseURL: url,
    launchOptions: { executablePath: process.env.CHROMIUM_PATH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  },
  webServer: {
    command: `npm run dev -- --port ${Number(port)} --strictPort --bypass-lock`, url, reuseExistingServer: true,
    // Online tests signal through a fake Nostr relay the tests serve (DECKARD_PUBLIC_RELAYS=1: the real ones).
    env: { VITE_TRYSTERO_RELAY: process.env.DECKARD_PUBLIC_RELAYS ? '' : 'ws://127.0.0.1:4199' },
  },
});
