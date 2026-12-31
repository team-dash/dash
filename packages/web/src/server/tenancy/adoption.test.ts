import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionConfig } from "@dash/core";
import { createUser } from "../auth.ts";
import { passwordHashOf } from "../account-email.ts";
import { baseDatabase, closeDb, getDb, users } from "../db.ts";
import { createDataSource, getDataSourceConfig } from "../services/data-sources.ts";
import { hashPassword } from "../crypto.ts";
import { accounts, createAccount } from "./accounts.ts";
import { resetAdoptionForTests, returnToSingleOrganization, tenancyReady } from "./adoption.ts";
import { runInOrganization } from "./context.ts";
import { installEgressGuard } from "./egress.ts";
import { InstallModeError, claimMove } from "./install-mode.ts";
import { createOrganization } from "./provisioning.ts";
import { findMainOrganization, listActiveOrganizations } from "./registry.ts";
import { affectedSources } from "./source-check.ts";
import { TEST_PASSWORD, destroyTenancy, emailedToken, send, useFreshTenancy } from "./test-tenancy.ts";

const config = { kind: "postgres", host: "db.example.com", database: "sales", user: "u", password: "p" } as ConnectionConfig;
const access = { workspaceId: "shared", includeUnowned: false };

/** Restart in the other mode, as a new process does. */
async function restart(mode: "multi" | "single"): Promise<void> {
  await closeDb();
  resetAdoptionForTests();
  process.env.DASH_MULTI_TENANCY = String(mode === "multi");
}

async function signIn(email: string, password: string): Promise<{ status: number; cookie: string }> {
  const response = await send("POST", "/api/auth/login", {}, { email, password });
  return { status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

/** A member who moved has no confirmed address. The first sign-in sends a link. */
async function confirmAddress(email: string, password: string): Promise<string> {
  expect(await signIn(email, password)).toEqual({ status: 403, cookie: "" });
  const token = await emailedToken(email, "/verify-email");
  const response = await send("POST", "/api/auth/verify-email", {}, { token, password });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

async function newApiToken(cookie: string, organization?: string): Promise<string> {
  const body = { name: "ci", scopes: ["read"], token: {} };
  const response = await send("POST", "/api/api-users", { cookie, organization }, body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { token: string }).token;
}

beforeEach(async () => {
  installEgressGuard();
  await useFreshTenancy();
  await restart("single");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await restart("multi");
  await destroyTenancy();
});

describe("the move of an existing install", () => {
  it("keeps passwords, tokens, and sources, in both directions", async () => {
    const admin = await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    const oldToken = await newApiToken((await signIn("ann@example.com", TEST_PASSWORD)).cookie);
    const source = { name: "Sales", description: "", config, createdBy: admin.id, workspaceId: "shared" };
    const oldSource = await createDataSource(source);

    await restart("multi");
    const cookie = await confirmAddress("ann@example.com", TEST_PASSWORD);
    const main = (await findMainOrganization())!;
    expect((await send("GET", "/api/dashboards", { token: oldToken })).status).toBe(200);
    expect((await send("GET", "/api/members", { cookie, organization: main.id })).status).toBe(200);
    const newToken = await newApiToken(cookie, main.id);
    const newSource = await runInOrganization(main, async () => {
      expect(await getDataSourceConfig(access, oldSource.id)).toEqual(config);
      return createDataSource(source);
    });
    const changed = await send("PATCH", "/api/users/me", { cookie, organization: main.id }, {
      currentPassword: TEST_PASSWORD,
      password: "a new long password",
    });
    expect(changed.status, await changed.text()).toBe(200);

    // The flag alone does not go back.
    await restart("single");
    await expect(getDb()).rejects.toBeInstanceOf(InstallModeError);

    await restart("multi");
    await returnToSingleOrganization();
    await restart("single");
    expect((await signIn("ann@example.com", TEST_PASSWORD)).status).toBe(401);
    expect((await signIn("ann@example.com", "a new long password")).status).toBe(200);
    for (const token of [oldToken, newToken]) {
      expect((await send("GET", "/api/dashboards", { token })).status).toBe(200);
    }
    for (const { id } of [oldSource, newSource]) expect(await getDataSourceConfig(access, id)).toEqual(config);
  });

  it("keeps a disabled account closed after the return to one organization", async () => {
    vi.stubEnv("DASH_EMAIL_VERIFICATION", "true");
    const ann = await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    await (await users()).updateOne({ _id: ann.id }, { $set: { emailVerifiedAt: "2026-01-01T00:00:00.000Z" } });
    const token = await newApiToken((await signIn("ann@example.com", TEST_PASSWORD)).cookie);
    await restart("multi");
    await tenancyReady();
    await (await accounts()).updateOne({ _id: ann.id }, { $set: { disabledAt: "2026-01-02T00:00:00.000Z" } });
    await returnToSingleOrganization();
    await restart("single");
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(401);
    expect((await signIn("ann@example.com", TEST_PASSWORD)).status).toBe(401);
    expect(await passwordHashOf({ email: "ann@example.com" })).toBeUndefined();
  });

  it("lists the sources that stop after the move, before the move", async () => {
    const admin = await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    const sources: Record<string, unknown> = {
      public: { kind: "postgres", connectionString: "postgres://u:p@8.8.8.8:5432/sales" },
      private: { kind: "postgres", host: "10.1.2.3", database: "sales" },
      loopback: { kind: "mongodb", connectionString: "mongodb://u:p@8.8.8.8:27017,[::1]:27017/sales" },
      native: { kind: "db2", host: "8.8.8.8", database: "sales" },
    };
    for (const [name, value] of Object.entries(sources)) {
      await createDataSource({ name, description: "", config: value as ConnectionConfig, createdBy: admin.id });
    }
    const found = (await affectedSources()).map(({ name, reason }) => [name, reason]);
    expect(found).toEqual([
      ["loopback", expect.stringContaining("private address ::1")],
      ["native", expect.stringContaining("Db2 is not available")],
      ["private", expect.stringContaining("private address 10.1.2.3")],
    ]);
  });

  it("registers one main organization when two servers start together", async () => {
    await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    await restart("multi");
    const first = tenancyReady();
    resetAdoptionForTests();
    await Promise.all([first, tenancyReady()]);
    expect(await listActiveOrganizations()).toHaveLength(1);
  });

  it("copies nothing while a different server has the move", async () => {
    await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    await restart("multi");
    const other = await claimMove(await baseDatabase());
    const ready = tenancyReady();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await (await accounts()).countDocuments()).toBe(0);
    await other!.release();
    await ready;
    expect(await (await accounts()).distinct("email")).toEqual(["ann@example.com"]);
  });

  it("does not join two people who have the same email", async () => {
    const member = await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    await restart("multi");
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const other = await createAccount({ email: "ann@example.com", name: "Other", password: "a different password" });
    await tenancyReady();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(member.id));
    expect(await (await accounts()).distinct("_id")).toEqual([other._id]);
    expect((await signIn("ann@example.com", TEST_PASSWORD)).status).toBe(401);
  });

  it("does not move the old demo admin with the published password", async () => {
    await createUser({ email: "ann@example.com", name: "Ann", password: TEST_PASSWORD, role: "admin" });
    const passwordHash = await hashPassword("dashadmin");
    await (await getDb()).collection("users").insertOne({
      _id: "demo" as never,
      email: "admin@dash.dev",
      name: "Demo",
      role: "admin",
      passwordHash,
      createdAt: "2020-01-01T00:00:00.000Z",
    });
    await restart("multi");
    expect((await signIn("admin@dash.dev", "dashadmin")).status).toBe(401);
    expect(await (await accounts()).distinct("email")).toEqual(["ann@example.com"]);
  });

  it("does not show the first-admin page when a multi-tenant install starts with the flag off", async () => {
    await restart("multi");
    await createOrganization("Acme");
    await restart("single");
    const response = await send("GET", "/api/auth/bootstrap");
    expect([response.status, await response.text()]).toEqual([503, expect.stringContaining("pnpm org single")]);
  });
});
