import { expect, it } from "vitest";
import { configurationProblems } from "./startup.ts";

const good = { NODE_ENV: "production", DASH_PUBLIC_URL: "https://cloud.dash.io", RESEND_API_KEY: "re_x", EMAIL_FROM: "Dash <a@b.co>", DASH_TRUST_PROXY: "true", SETUP_TOKEN: "x".repeat(32) };

it("accepts a complete production configuration, and local development with no address", () => {
  expect(configurationProblems(good, [])).toEqual([]);
  expect(configurationProblems({ NODE_ENV: "development" }, [])).toEqual([]);
});

it.each([
  ["no address", { DASH_PUBLIC_URL: "" }, []],
  ["an http address", { DASH_PUBLIC_URL: "http://cloud.dash.io" }, []],
  ["no email key", { RESEND_API_KEY: "" }, []],
  ["a sender that is not an address", { EMAIL_FROM: "Dash" }, []],
  ["a short setup token", { SETUP_TOKEN: "x".repeat(31) }, []],
  ["a PostgreSQL password for all servers", { PGPASSWORD: "secret" }, []],
  ["no answer about a proxy", { DASH_TRUST_PROXY: "" }, []],
  ["the proxy variable", { NODE_USE_ENV_PROXY: "1" }, []],
  ["the proxy option", {}, ["--use-env-proxy"]],
  ["the proxy option in NODE_OPTIONS", { NODE_OPTIONS: "--max-old-space-size=512 --use-env-proxy" }, []],
])("refuses %s", (_name, change, args) => {
  expect(configurationProblems({ ...good, ...change } as NodeJS.ProcessEnv, args)).toHaveLength(1);
});
