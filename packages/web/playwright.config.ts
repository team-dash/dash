import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";

const PORT = 4173;
// Playwright reads this file again in each worker. The first name stays.
process.env.DASH_BROWSER_TEST_DATABASE ??= `dash_browser_${randomBytes(4).toString("hex")}`;
const host = process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1";
const mongoPort = process.env.DASH_TEST_MONGODB_PORT ?? "27029";
// The tests prepare organizations in this database with the functions of the server.
process.env.MONGODB_URI = `mongodb://dash:dash@${host}:${mongoPort}/${process.env.DASH_BROWSER_TEST_DATABASE}?authSource=admin`;
process.env.DASH_SECRET = "browser-test-secret";
process.env.SETUP_TOKEN = "browser-test-token-with-32-characters";

export default defineConfig({
  testDir: "./tests",
  globalTeardown: "./tests/remove-database.ts",
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 20_000,
  // Each page of a new server leads to the setup, so the setup comes first.
  projects: [
    { name: "setup", testMatch: "setup.spec.ts" },
    { name: "app", testIgnore: "setup.spec.ts", dependencies: ["setup"] },
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: "chromium",
    launchOptions: { executablePath: process.env.DASH_TEST_CHROMIUM_PATH },
    screenshot: "only-on-failure",
  },
  webServer: {
    command: `node_modules/.bin/vite dev --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/ping`,
    env: {
      MONGODB_URI: process.env.MONGODB_URI,
      DASH_SECRET: process.env.DASH_SECRET,
      SETUP_TOKEN: process.env.SETUP_TOKEN,
    },
  },
});
