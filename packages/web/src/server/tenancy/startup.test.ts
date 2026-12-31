import { expect, it } from "vitest";
import { multiTenancyProblems } from "./startup.ts";

const good = { NODE_ENV: "production", DASH_PUBLIC_URL: "https://cloud.dash.io", RESEND_API_KEY: "re_x", AUTH_EMAIL_FROM: "Dash <a@b.co>", DASH_TRUST_PROXY: "true" };

it("accepts a complete production configuration, and local development with no address", () => {
  expect(multiTenancyProblems(good, [])).toEqual([]);
  expect(multiTenancyProblems({ NODE_ENV: "development" }, [])).toEqual([]);
});

it.each([
  ["no address", { DASH_PUBLIC_URL: "" }, []],
  ["an http address", { DASH_PUBLIC_URL: "http://cloud.dash.io" }, []],
  ["no email key", { RESEND_API_KEY: "" }, []],
  ["a sender that is not an address", { AUTH_EMAIL_FROM: "Dash" }, []],
  ["email verification off", { DASH_EMAIL_VERIFICATION: "false" }, []],
  ["a managed instance", { DASH_CLOUD_MANAGED: "true" }, []],
  ["the cloud gateway", { DASH_CLOUD_GATEWAY: "true" }, []],
  ["a PostgreSQL password for all servers", { PGPASSWORD: "secret" }, []],
  ["no answer about a proxy", { DASH_TRUST_PROXY: "" }, []],
  ["the proxy variable", { NODE_USE_ENV_PROXY: "1" }, []],
  ["the proxy option", {}, ["--use-env-proxy"]],
  ["the proxy option in NODE_OPTIONS", { NODE_OPTIONS: "--max-old-space-size=512 --use-env-proxy" }, []],
])("refuses %s", (_name, change, args) => {
  expect(multiTenancyProblems({ ...good, ...change } as NodeJS.ProcessEnv, args)).toHaveLength(1);
});
