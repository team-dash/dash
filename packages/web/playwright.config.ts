import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";
import { OPERATOR_LINK_HASH } from "./tests/operator-link.ts";

const PORT = 4173;
// Playwright reads this file again in each worker. The first name stays.
process.env.DASH_BROWSER_TEST_DATABASE ??= `dash_browser_${randomBytes(4).toString("hex")}`;
const host = process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1";
const mongoPort = process.env.DASH_TEST_MONGODB_PORT ?? "27029";
// The tests prepare organizations in this database with the functions of the server.
process.env.MONGODB_URI = `mongodb://dash:dash@${host}:${mongoPort}/${process.env.DASH_BROWSER_TEST_DATABASE}?authSource=admin`;
process.env.DASH_MULTI_TENANCY = "true";

export default defineConfig({
  testDir: "./tests",
  globalTeardown: "./tests/remove-databases.ts",
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 20_000,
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
      DASH_MULTI_TENANCY: "true",
      MONGODB_URI: process.env.MONGODB_URI,
      DASH_OPERATOR_INVITE_HASH: OPERATOR_LINK_HASH,
      DASH_OPERATOR_INVITE_EXPIRES_AT: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    },
  },
});
