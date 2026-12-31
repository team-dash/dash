import { createHmac } from "node:crypto";
import { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_COLLECTIONS } from "../db-collections.ts";
import { dashboards } from "../db.ts";
import { hashSecret } from "../crypto.ts";
import { accountOrganizations } from "../tenancy/accounts.ts";
import { runInOrganization } from "../tenancy/context.ts";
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
import { withRawDatabase } from "../test-db.ts";
import { audited, readAudit } from "./audit.ts";
import { newOperatorLink } from "./operators.ts";
import { removeDeletedOrganizations } from "./organizations.ts";
import { operatorSessions, operators } from "./store.ts";

const PASSWORD = "operator password";
const ORGANIZATIONS = "/operator/api/organizations";

/** The number of stored documents of one organization. */
function rowsOf(organizationId: string): Promise<number> {
  return withRawDatabase(async (db) => {
    const counts = await Promise.all(TENANT_COLLECTIONS.map((name) => db.collection(name).countDocuments({ organizationId })));
    return counts.reduce((sum, count) => sum + count, 0);
  });
}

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
    expect(await rowsOf(id)).toBe(0);
    expect(await change(operator, id, { action: "keep" })).toBe(404);
    expect(await runInOrganization(other, async () => (await dashboards()).countDocuments())).toBe(0);
    expect((await createOrganization("Acme")).id).not.toBe(id);
    const lines = (await readAudit()).reverse();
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
  });

  it("removes the key first, continues with the others after an error, and completes on the next call", async () => {
    const operator = await newOperator();
    const [first, second] = [await createOrganization("Acme"), await createOrganization("Globex")];
    for (const { id, name } of [first, second]) await change(operator, id, { action: "delete", name });
    const later = new Date(Date.now() + 31 * 24 * 60 * 60 * 1000);
    const status = async ({ id }: { id: string }) => (await (await organizations()).findOne({ _id: id }))?.status;

    const remove = vi.spyOn(Collection.prototype, "deleteMany").mockRejectedValueOnce(new Error("stopped"));
    await expect(removeDeletedOrganizations(later)).rejects.toMatchObject({ errors: [new Error("stopped")] });
    remove.mockRestore();
    expect([await status(first), await status(second)]).toEqual(["deleting", "deleted"]);
    expect(await rowsOf(first.id)).toBeGreaterThan(0);
    const keys = await withRawDatabase((db) => db.collection<{ _id: string }>("settings").countDocuments({ _id: /:data_key$/ }));
    expect(keys).toBe(0);

    expect(await removeDeletedOrganizations(later)).toBe(1);
    expect(await rowsOf(first.id)).toBe(0);
  });

  it("keeps the order of audit lines that have the same time", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const entry = { operator: "system", action: "create_organization", target: "Acme" } as const;
      for (let count = 0; count < 5; count += 1) {
        await expect(audited(entry, () => Promise.reject(new Error("stopped")))).rejects.toThrow("stopped");
      }
      const results = (await readAudit()).map((line) => line.result);
      expect(results).toEqual(Array.from({ length: 5 }, () => ["failed", "started"]).flat());
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not stop a deletion after the 30 days, because the removal can already run", async () => {
    const operator = await newOperator();
    const { id } = await createOrganization("Acme");
    await change(operator, id, { action: "delete", name: "Acme" });
    await (await organizations()).updateOne({ _id: id }, { $set: { deleteAfter: new Date().toISOString() } });
    expect(await change(operator, id, { action: "keep" })).toBe(409);
    expect(await removeDeletedOrganizations()).toBe(1);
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
    expect(await change(operator, id, { ...invite, email: ada.account.email })).toBe(409);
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
