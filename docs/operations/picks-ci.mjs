import { fileURLToPath } from 'node:url';

const baseURL = 'http://127.0.0.1:4187';

export default {
  testDir: '../../e2e',
  testMatch: 'daily-picks.spec.ts',
  workers: 1,
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: '../../artifacts/picks-ci.json' }]],
  use: { baseURL, browserName: 'chromium' },
  webServer: {
    cwd: fileURLToPath(new URL('../../', import.meta.url)),
    command: 'node node_modules/vite/bin/vite.js preview --config docs/operations/picks-static.mjs --host 127.0.0.1 --port 4187 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
};
