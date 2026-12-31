import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { oauthClients } from "./db.ts";
import { installEgressGuard } from "./tenancy/egress.ts";
import {
  TEST_PASSWORD,
  createPerson,
  createTestOrganization,
  destroyTenancy,
  send,
  useFreshTenancy,
} from "./tenancy/test-tenancy.ts";

beforeEach(async () => {
  installEgressGuard();
  await useFreshTenancy();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await destroyTenancy();
});

async function login(email: string, password = TEST_PASSWORD, headers?: Record<string, string>): Promise<number> {
  return (await send("POST", "/api/auth/login", { headers }, { email, password })).status;
}

function count(statuses: number[]): Record<number, number> {
  const groups = Map.groupBy(statuses, (status) => status);
  return Object.fromEntries([...groups].map(([status, all]) => [status, all.length]));
}

it.each(["ann@example.com", "nobody@example.com"])("stops parallel guesses for %s after 10 attempts", async (email) => {
  await createPerson("ann");
  await createPerson("bob");
  expect(count(await Promise.all(Array.from({ length: 25 }, () => login(email, "wrong"))))).toEqual({ 401: 10, 429: 15 });
  expect(await login(email)).toBe(429);
  expect(await login("bob@example.com")).toBe(200);
});

it("does not let one caller lock out a person at a different address or with a session", async () => {
  vi.stubEnv("DASH_TRUST_PROXY", "true");
  const ann = await createPerson("ann");
  const organization = (await createTestOrganization("Acme", ann)).id;
  const from = (address: string, password: string) => login("ann@example.com", password, { "x-forwarded-for": address });
  const wrong = await Promise.all(Array.from({ length: 12 }, () => from("203.0.113.9", "wrong")));
  expect(count(wrong)).toEqual({ 401: 10, 429: 2 });
  expect(await from("203.0.113.10", TEST_PASSWORD)).toBe(200);
  await Promise.all(Array.from({ length: 12 }, () => login("ann@example.com", "wrong")));
  const body = { password: "a new long password", currentPassword: TEST_PASSWORD };
  expect((await send("PATCH", "/api/users/me", { cookie: ann.cookie, organization }, body)).status).toBe(200);
});

it("starts the count of an email again after a correct password", async () => {
  await createPerson("ann");
  for (let round = 0; round < 2; round += 1) {
    await Promise.all(Array.from({ length: 9 }, () => login("ann@example.com", "wrong")));
    expect(await login("ann@example.com")).toBe(200);
  }
});

it("stops one client address that tries many emails, also with a false forwarded address", async () => {
  vi.stubEnv("DASH_TRUST_PROXY", "true");
  const attempt = (index: number, address: string) =>
    login(`person${index}@example.com`, "wrong", { "x-forwarded-for": `198.51.100.${index}, ${address}` });
  const statuses = await Promise.all(Array.from({ length: 102 }, (_, index) => attempt(index, "203.0.113.9")));
  expect(count(statuses)).toEqual({ 401: 100, 429: 2 });
  expect(await attempt(1, "203.0.113.10")).toBe(401);
  // Each of the 101 checks calculates one slow password hash.
}, 20_000);

it("asks for the current password, and then stops the other sessions", async () => {
  const ann = await createPerson("ann");
  const organization = (await createTestOrganization("Acme", ann)).id;
  const other = await send("POST", "/api/auth/login", {}, { email: "ann@example.com", password: TEST_PASSWORD });
  const otherCookie = other.headers.get("set-cookie")!.split(";")[0]!;
  const session = { cookie: ann.cookie, organization };
  const change = (body: object) => send("PATCH", "/api/users/me", session, body);

  expect((await change({ password: "a new long password" })).status).toBe(403);
  expect((await change({ password: "a new long password", currentPassword: "wrong" })).status).toBe(403);
  expect(await login("ann@example.com")).toBe(200);
  expect((await change({ password: "a new long password", currentPassword: TEST_PASSWORD })).status).toBe(200);
  expect((await send("GET", "/api/dashboards", session)).status).toBe(200);
  expect((await send("GET", "/api/dashboards", { cookie: otherCookie, organization })).status).toBe(401);
});

it("limits the OAuth clients of one address, and marks an unused client for deletion", async () => {
  vi.stubEnv("DASH_TRUST_PROXY", "true");
  const register = async (address: string) =>
    (await send("POST", "/oauth/register", { headers: { "x-forwarded-for": address } }, { redirect_uris: ["https://a.example/cb"] }))
      .status;
  // One IPv6 network counts as one address.
  const statuses = await Promise.all(Array.from({ length: 32 }, (_, index) => register(`2001:db8:1:2::${index}`)));
  expect(count(statuses)).toEqual({ 201: 30, 429: 2 });
  expect(await register("2001:db8:1:3::1")).toBe(201);
  expect(await (await oauthClients()).countDocuments({ unusedUntil: { $type: "date" } })).toBe(31);
});
