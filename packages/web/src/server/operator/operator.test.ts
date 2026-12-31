import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseDatabase, closeDb, dashboards } from "../db.ts";
import { hashSecret } from "../crypto.ts";
import { accountOrganizations } from "../tenancy/accounts.ts";
import { runInOrganization } from "../tenancy/context.ts";
import { organizationDatabaseNames } from "../tenancy/names.ts";
import { createOrganization } from "../tenancy/provisioning.ts";
import { organizations } from "../tenancy/registry.ts";
import {
  TEST_PASSWORD,
  createPerson,
  createTestOrganization,
  destroyTenancy,
  emailedToken,
  emailsTo,
  send,
  useFreshTenancy,
  type Caller,
} from "../tenancy/test-tenancy.ts";
import { newOperatorLink } from "./operators.ts";
import { removeDeletedOrganizations } from "./organizations.ts";
import { operatorAudit, operatorSessions, operators } from "./store.ts";

const PASSWORD = "operator password";
const ORGANIZATIONS = "/operator/api/organizations";

beforeEach(useFreshTenancy);
afterEach(() => {
  vi.unstubAllEnvs();
  return destroyTenancy();
});

async function setup(token: string, email = "op@example.com"): Promise<Response> {
  return send("POST", "/operator/api/setup", {}, { token, email, name: "Op", password: PASSWORD });
}

function cookieOf(response: Response): string {
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

function linkToken(hours?: number): string {
  return newOperatorLink(hours).url.split("#")[1]!;
}

async function newOperator(): Promise<Caller> {
  const response = await setup(linkToken());
  expect(response.status).toBe(201);
  return { cookie: cookieOf(response) };
}

async function change(operator: Caller, id: string, body: Record<string, unknown>): Promise<number> {
  return (await send("PATCH", `${ORGANIZATIONS}/${id}`, operator, { password: PASSWORD, ...body })).status;
}

describe("the first operator", () => {
  it("accepts a link with its own signature one time, and only before it expires", async () => {
    const token = linkToken();
    const [time, nonce, signature] = token.split(".");
    expect(Number(time) - Date.now()).toBeGreaterThan(23.9 * 60 * 60 * 1000);
    expect(Number(time) - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    const later = `${Number(time) + 1}.${nonce}.${signature}`;
    for (const wrong of [linkToken(-1), later, `${time}.${nonce}.`, `${time}.${nonce}`]) {
      expect((await setup(wrong)).status, wrong).toBe(400);
    }
    vi.stubEnv("DASH_SECRET", "the secret of a different server");
    expect((await setup(token)).status).toBe(400);
    vi.stubEnv("DASH_SECRET", "unit-test-secret");
    const answers = await Promise.all(["a@example.com", "b@example.com"].map((email) => setup(token, email)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 400]);
    expect(await (await operators()).countDocuments()).toBe(1);
  });

  it("makes and accepts no signed link with the public example secret", async () => {
    vi.stubEnv("DASH_SECRET", "change-me-in-production");
    expect(() => newOperatorLink()).toThrow("Set DASH_SECRET");
    const payload = `${Date.now() + 60_000}.nonce`;
    for (const secret of ["change-me-in-production", "dash-dev-secret", ""]) {
      const signature = createHmac("sha256", secret).update(`dash-operator-link:${payload}`).digest("base64url");
      expect((await setup(`${payload}.${signature}`)).status, secret).toBe(400);
    }
  });

  it("does not have an operator area with one organization", async () => {
    vi.stubEnv("DASH_MULTI_TENANCY", "false");
    expect((await setup("a".repeat(43))).status).toBe(404);
    expect((await send("GET", ORGANIZATIONS)).status).toBe(404);
  });
});

describe("operator sessions", () => {
  it("does not mix the sessions of accounts and operators", async () => {
    const operator = await newOperator();
    const person = await createPerson("ada");
    const organization = await createTestOrganization("Acme", person);
    // The same secret under the cookie name of the other area.
    const personSecret = person.cookie.split("=")[1]!;
    const operatorSecret = operator.cookie!.split("=")[1]!;
    for (const cookie of [person.cookie, `dash_operator=${personSecret}`]) {
      expect((await send("GET", ORGANIZATIONS, { cookie })).status).toBe(401);
      const body = { password: TEST_PASSWORD, action: "suspend" };
      expect((await send("PATCH", `${ORGANIZATIONS}/${organization.id}`, { cookie }, body)).status).toBe(401);
    }
    for (const cookie of [operator.cookie, `dash_session=${operatorSecret}`]) {
      const caller = { cookie, organization: organization.id };
      expect((await send("GET", "/api/dashboards", caller)).status).toBe(401);
      expect((await send("GET", "/api/account/organizations", caller)).status).toBe(401);
    }
    expect((await send("GET", ORGANIZATIONS, operator)).status).toBe(200);
  });

  it("ends after the time limit, after sign-out, and with the operator", async () => {
    const operator = await newOperator();
    const status = async () => (await send("GET", "/operator/api/session", operator)).status;
    const secret = { _id: hashSecret(operator.cookie!.split("=")[1]!) };
    const session = await (await operatorSessions()).findOne(secret);
    const minutes = (session!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
    await (await operatorSessions()).updateOne(secret, { $set: { expiresAt: new Date() } });
    expect(await status()).toBe(401);
    const signedIn = await send("POST", "/operator/api/session", {}, { email: "op@example.com", password: PASSWORD });
    expect(signedIn.headers.get("set-cookie")).toContain("SameSite=Strict");
    operator.cookie = cookieOf(signedIn);
    expect(await status()).toBe(200);
    await send("DELETE", "/operator/api/session", operator);
    expect(await status()).toBe(401);
  });

  it("makes no change without the password, or from a different site", async () => {
    const operator = await newOperator();
    const { id } = await createOrganization("Acme");
    const suspend = { action: "suspend" };
    const path = `${ORGANIZATIONS}/${id}`;
    expect((await send("PATCH", path, operator, suspend)).status).toBe(400);
    expect((await send("PATCH", path, operator, { ...suspend, password: "wrong" })).status).toBe(403);
    const evil = { ...operator, headers: { origin: "https://evil.example" } };
    expect((await send("PATCH", path, evil, { ...suspend, password: PASSWORD })).status).toBe(403);
    // A bearer token does not turn the origin check off here.
    evil.headers = { origin: "https://evil.example", authorization: "Bearer x" } as typeof evil.headers;
    expect((await send("PATCH", path, evil, { ...suspend, password: PASSWORD })).status).toBe(403);
    const { organizations } = await (await send("GET", ORGANIZATIONS, operator)).json();
    expect(organizations).toMatchObject([{ id, status: "active" }]);
  });
});

describe("organization lifecycle", () => {
  it("creates, suspends, and resumes an organization", async () => {
    const operator = await newOperator();
    const created = await send("POST", ORGANIZATIONS, operator, {
      password: PASSWORD,
      name: "Acme",
      adminEmail: "ada@example.com",
    });
    const answer = await created.text();
    const token = await emailedToken("ada@example.com", "/invite");
    // The operator must not see the link of the first admin.
    expect(answer).not.toContain(token);
    const { id } = JSON.parse(answer) as { id: string };

    const joined = await send("POST", "/api/auth/invitation/accept", {}, { token, name: "Ada", password: TEST_PASSWORD });
    expect(joined.status).toBeLessThan(300);
    const ada = { cookie: cookieOf(joined), organization: id };
    const open = async () => (await send("GET", "/api/dashboards", ada)).status;
    expect(await open()).toBe(200);

    expect(await change(operator, id, { action: "suspend" })).toBe(200);
    expect(await open()).toBe(404);
    expect(await change(operator, id, { action: "resume" })).toBe(200);
    expect(await open()).toBe(200);
  });

  it("deletes an organization after 30 days, unless an operator stops the deletion", async () => {
    const operator = await newOperator();
    const person = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", person);
    const other = await createTestOrganization("Globex", person);
    const open = async () =>
      (await send("GET", "/api/dashboards", { cookie: person.cookie, organization: id })).status;
    expect(await change(operator, id, { action: "delete", name: "Globex" })).toBe(400);
    expect(await change(operator, id, { action: "delete", name: "Acme" })).toBe(200);
    expect(await open()).toBe(404);
    // An operator can stop the deletion until the data is gone.
    expect(await change(operator, id, { action: "keep" })).toBe(200);
    expect(await change(operator, id, { action: "resume" })).toBe(200);
    expect(await open()).toBe(200);
    expect(await change(operator, id, { action: "delete", name: "Acme" })).toBe(200);

    const day = 24 * 60 * 60 * 1000;
    expect(await removeDeletedOrganizations(new Date(Date.now() + 29 * day))).toBe(0);
    expect(await removeDeletedOrganizations(new Date(Date.now() + 31 * day))).toBe(1);
    const client = (await baseDatabase()).client;
    for (const name of Object.values(organizationDatabaseNames(id))) {
      expect(await client.db(name).listCollections().toArray()).toEqual([]);
    }
    expect(await change(operator, id, { action: "keep" })).toBe(404);
    expect(await runInOrganization(other, async () => (await dashboards()).countDocuments())).toBe(0);
    expect((await createOrganization("Acme")).id).not.toBe(id);
    const lines = await (await operatorAudit()).find().sort({ at: 1 }).toArray();
    expect(lines.map((line) => `${line.action} ${line.result}`)).toEqual([
      "create_operator started",
      "delete_organization started",
      "delete_organization failed",
      "delete_organization started",
      "keep_organization started",
      "resume_organization started",
      "delete_organization started",
      "remove_organization_data started",
    ]);
    // This test drops two databases with approximately 90 collections.
  }, 20_000);

  it("removes the key before the data, and completes a removal that stopped", async () => {
    const operator = await newOperator();
    const organization = await createOrganization("Acme");
    await change(operator, organization.id, { action: "delete", name: "Acme" });
    const db = (await baseDatabase()).client.db(organization.settingsDatabase);
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    const drop = vi.spyOn(Object.getPrototypeOf(db), "dropCollection").mockRejectedValueOnce(new Error("stopped"));
    await expect(removeDeletedOrganizations(later)).rejects.toMatchObject({ errors: [new Error("stopped")] });
    expect(await db.collection<{ _id: string }>("settings").findOne({ _id: "data_key" })).toBeNull();
    drop.mockRestore();
    expect(await removeDeletedOrganizations(later)).toBe(1);
    expect(await db.listCollections().toArray()).toEqual([]);
  });

  it("does not stop a deletion after the 30 days, because the removal can already run", async () => {
    const operator = await newOperator();
    const { id } = await createOrganization("Acme");
    await change(operator, id, { action: "delete", name: "Acme" });
    await (await organizations()).updateOne({ _id: id }, { $set: { deleteAfter: new Date().toISOString() } });
    expect(await change(operator, id, { action: "keep" })).toBe(409);
    expect(await removeDeletedOrganizations()).toBe(1);
  });

  it("lists and removes the other organizations when one of them has a wrong database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const operator = await newOperator();
    const [broken, second] = [await createOrganization("Acme"), await createOrganization("Globex")];
    const { client } = await baseDatabase();
    // This database is empty, as after a change of DASH_DATA_MONGODB_URI.
    await client.db(broken.dataDatabase).dropDatabase();
    await closeDb();
    const list = await (await send("GET", ORGANIZATIONS, operator)).json();
    expect(list.organizations).toMatchObject([{ name: "Acme", unavailable: true }, { name: "Globex", unavailable: false }]);

    for (const { id, name } of [broken, second]) await change(operator, id, { action: "delete", name });
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    await expect(removeDeletedOrganizations(later)).rejects.toThrow("could not remove 1");
    const status = async (id: string) => (await (await organizations()).findOne({ _id: id }))?.status;
    expect([await status(broken.id), await status(second.id)]).toEqual(["deleting", "deleted"]);
    // The settings and the key are still there.
    const settings = (await baseDatabase()).client.db(broken.settingsDatabase).collection<{ _id: string }>("settings");
    expect(await settings.findOne({ _id: "data_key" })).not.toBeNull();
  });

  it("invites an admin only when the organization has none", async () => {
    const operator = await newOperator();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const invite = { action: "invite_admin", email: "new@example.com" };
    expect(await change(operator, id, invite)).toBe(409);
    expect(emailsTo("new@example.com")).toEqual([]);
    const body = { password: PASSWORD, email: ada.account.email, disabled: true };
    expect((await send("PATCH", "/operator/api/accounts", operator, body)).status).toBe(200);
    expect(await change(operator, id, invite)).toBe(200);
    expect(emailsTo("new@example.com")).toHaveLength(1);
  });

  it("stops each session and token of a disabled account", async () => {
    const operator = await newOperator();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const session = { cookie: ada.cookie, organization: id };
    const issued = await send("POST", "/api/api-users", session, { name: "ci", scopes: ["read"], token: {} });
    const { token } = (await issued.json()) as { token: string };
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(200);
    const set = (disabled: boolean) =>
      send("PATCH", "/operator/api/accounts", operator, { password: PASSWORD, email: ada.account.email, disabled });
    await set(true);
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(401);
    expect((await send("GET", "/api/dashboards", session)).status).toBe(401);
    const signIn = { email: ada.account.email, password: TEST_PASSWORD };
    expect((await send("POST", "/api/auth/login", {}, signIn)).status).toBe(401);
    await set(false);
    expect((await send("POST", "/api/auth/login", {}, signIn)).status).toBe(200);
    expect(await accountOrganizations(ada.account._id)).toMatchObject([{ id }]);
  });

  it("opens only private ranges, and applies them and the limits to the next request", async () => {
    const operator = await newOperator();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    for (const range of ["0.0.0.0/0", "10.0.0.0/4", "8.8.8.0/24", "169.254.0.0/16", "127.0.0.0/8", "10.0.0.0"]) {
      expect(await change(operator, id, { action: "private_ranges", ranges: [range] }), range).toBe(400);
    }
    expect(await change(operator, id, { action: "private_ranges", ranges: ["10.20.0.0/16"] })).toBe(200);
    const limits = { queries: 1, jobs: 1, sources: 1, rows: 1 };
    expect(await change(operator, id, { action: "limits", limits })).toBe(200);
    const { organizations } = await (await send("GET", ORGANIZATIONS, operator)).json();
    expect(organizations).toMatchObject([{ id, privateRanges: ["10.20.0.0/16"], limits, needsAdmin: false }]);
  });
});
