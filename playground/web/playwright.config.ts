import { defineConfig } from "@playwright/test";

const testPort = 5185;
const atlasPort = 8123;
const externalBaseUrl = process.env.LITTLEPRESS_PLAYGROUND_TEST_BASE_URL;
const testBaseUrl = externalBaseUrl ?? `http://127.0.0.1:${testPort}`;

// The browser tests read device-frame artwork through the dev server's `/atlas-lab/` proxy, which
// forwards to the Atlas data service. Starting it here keeps `pnpm test:render` self-contained: a
// missing Atlas service only shows up as images with naturalWidth 0, which reads like a layout bug.
const atlasService = {
  command: `uv run --directory ../../atlas/retrieval python ../catalog/serve.py ${atlasPort}`,
  url: `http://127.0.0.1:${atlasPort}/api/lab/health`,
  reuseExistingServer: true,
  timeout: 120_000,
};

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: testBaseUrl,
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
  },
  webServer: externalBaseUrl
    ? undefined
    : [
        {
          command: `corepack pnpm@11.22.0 exec vite --host 127.0.0.1 --port ${testPort} --strictPort`,
          url: testBaseUrl,
          reuseExistingServer: false,
          timeout: 30_000,
        },
        atlasService,
      ],
});
