import { createHmac } from "node:crypto";
import { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TENANT_COLLECTIONS } from "../db-collections.ts";
import { dashboards, sessions } from "../db.ts";
import { accountOrganizations, accounts, addMember } from "../tenancy/accounts.ts";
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
import { newSystemAdminLink } from "./admins.ts";
import { removeDeletedOrganizations } from "./organizations.ts";

const PASSWORD = "system password";
const ORGANIZATIONS = "/system/api/organizations";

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

async function claim(token: string, email = "sys@example.com", password = PASSWORD): Promise<Response> {
  return send("POST", "/system/api/link", {}, { token, email, name: "Sys", password });
}

function cookieOf(response: Response): string {
  return response.headers.get("set-cookie")!.split(";")[0]!;
}

function linkToken(hours?: number): string {
  return newSystemAdminLink(hours).url.split("#")[1]!;
}

async function newSystemAdmin(): Promise<Caller> {
  const response = await claim(linkToken());
  expect(response.status).toBe(201);
  return { cookie: cookieOf(response) };
}

async function change(admin: Caller, id: string, body: Record<string, unknown>): Promise<number> {
  return (await send("PATCH", `${ORGANIZATIONS}/${id}`, admin, { password: PASSWORD, ...body })).status;
}

const systemAdmins = async () => (await accounts()).countDocuments({ systemAdmin: true });

describe("the link for a System Admin", () => {
  it("works one time with its own signature, and only before it expires", async () => {
    const token = linkToken();
    const [time, nonce, signature] = token.split(".");
    expect(Number(time) - Date.now()).toBeGreaterThan(23.9 * 60 * 60 * 1000);
    expect(Number(time) - Date.now()).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    const later = `${Number(time) + 1}.${nonce}.${signature}`;
    for (const wrong of [linkToken(-1), later, `${time}.${nonce}.`, `${time}.${nonce}`]) {
      expect((await claim(wrong)).status, wrong).toBe(400);
    }
    vi.stubEnv("DASH_SECRET", "the secret of a different server");
    expect((await claim(token)).status).toBe(400);
    vi.stubEnv("DASH_SECRET", "unit-test-secret");
    const answers = await Promise.all(["a@example.com", "b@example.com"].map((email) => claim(token, email)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 400]);
    expect(await systemAdmins()).toBe(1);
  });

  it("is not possible with the public example secret", async () => {
    vi.stubEnv("DASH_SECRET", "change-me-in-production");
    expect(() => newSystemAdminLink()).toThrow("Set DASH_SECRET");
    const payload = `${Date.now() + 60_000}.nonce`;
    for (const secret of ["change-me-in-production", "dash-dev-secret", ""]) {
      const signature = createHmac("sha256", secret).update(`dash-system-admin-link:${payload}`).digest("base64url");
      expect((await claim(`${payload}.${signature}`)).status, secret).toBe(400);
    }
  });

  it("gives the role to an account only with its password", async () => {
    const ada = await createPerson("ada");
    const token = linkToken();
    expect((await claim(token, ada.account.email, "not the password")).status).toBe(403);
    expect(await systemAdmins()).toBe(0);
    // The wrong password did not use up the link.
    expect((await claim(token, ada.account.email, TEST_PASSWORD)).status).toBe(201);
    expect((await send("GET", ORGANIZATIONS, ada)).status).toBe(200);
  });
});

describe("the System Admin role", () => {
  it("opens the system area only for a System Admin with a session", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const adminBody = { password: TEST_PASSWORD, email: ada.account.email, systemAdmin: true };
    for (const caller of [{}, ada]) {
      for (const path of [ORGANIZATIONS, "/system/api/audit", "/system/api/admins"]) {
        expect((await send("GET", path, caller)).status, path).toBe(403);
      }
      const suspend = { password: TEST_PASSWORD, action: "suspend" };
      expect((await send("PATCH", `${ORGANIZATIONS}/${id}`, caller, suspend)).status).toBe(403);
      expect((await send("PATCH", "/system/api/admins", caller, adminBody)).status).toBe(403);
    }
    expect((await send("PATCH", "/system/api/admins", admin, { ...adminBody, password: PASSWORD })).status).toBe(200);
    expect((await send("GET", ORGANIZATIONS, ada)).status).toBe(200);
    // A token of a System Admin does not open the area.
    const session = { cookie: ada.cookie, organization: id };
    const issued = await send("POST", "/api/api-users", session, { name: "ci", scopes: ["read"], token: {} });
    const { token } = (await issued.json()) as { token: string };
    expect((await send("GET", ORGANIZATIONS, { ...ada, token })).status).toBe(403);
    // The role ends at once, also in an open session.
    const remove = { password: PASSWORD, email: ada.account.email, systemAdmin: false };
    expect((await send("PATCH", "/system/api/admins", admin, remove)).status).toBe(200);
    expect((await send("GET", ORGANIZATIONS, ada)).status).toBe(403);
    expect((await send("GET", "/api/dashboards", session)).status).toBe(200);
  });

  it("gives the role only to an active account, and does not let people remove or disable themselves", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const set = (path: string, body: object) => send("PATCH", path, admin, { password: PASSWORD, ...body });
    const own = { email: "sys@example.com" };
    expect((await set("/system/api/admins", { ...own, systemAdmin: false })).status).toBe(409);
    expect((await set("/system/api/accounts", { ...own, disabled: true })).status).toBe(409);
    await (await accounts()).updateOne({ _id: ada.account._id }, { $set: { emailVerifiedAt: null } });
    for (const email of [ada.account.email, "nobody@example.com"]) {
      expect((await set("/system/api/admins", { email, systemAdmin: true })).status, email).toBe(404);
    }
    expect(await systemAdmins()).toBe(1);
  });

  it("shows no data of an organization until the person joins it, and its admins see that", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const globex = await createTestOrganization("Globex", ada);
    const inside = { ...admin, organization: id };
    const open = async () => (await send("GET", "/api/dashboards", inside)).status;
    const status = await open();
    expect(status).toBeGreaterThanOrEqual(400);

    expect(await change(admin, id, { action: "join" })).toBe(200);
    expect(await open()).toBe(200);
    expect(await change(admin, id, { action: "join" })).toBe(409);
    expect((await send("GET", "/api/dashboards", { ...admin, organization: globex.id })).status).toBe(status);
    expect(await change(admin, id, { action: "leave" })).toBe(200);
    expect(await open()).toBe(status);

    const access = async (organization: string) => {
      const response = await send("GET", "/api/system-access", { cookie: ada.cookie, organization });
      return ((await response.json()) as { entries: unknown[] }).entries;
    };
    expect(await access(id)).toMatchObject([
      { by: "sys@example.com", action: "leave_organization" },
      { by: "sys@example.com", action: "join_organization" },
    ]);
    expect(await access(globex.id)).toEqual([]);
  });

  it("does not leave an organization with no other admin", async () => {
    const admin = await newSystemAdmin();
    const { id } = await createOrganization("Acme");
    expect(await change(admin, id, { action: "join" })).toBe(200);
    expect(await change(admin, id, { action: "leave" })).toBe(409);
    expect((await send("GET", "/api/dashboards", { ...admin, organization: id })).status).toBe(200);
  });

  it("makes no change without the password, or from a different site", async () => {
    const admin = await newSystemAdmin();
    const { id } = await createOrganization("Acme");
    const suspend = { action: "suspend" };
    const path = `${ORGANIZATIONS}/${id}`;
    expect((await send("PATCH", path, admin, suspend)).status).toBe(400);
    expect((await send("PATCH", path, admin, { ...suspend, password: "wrong" })).status).toBe(403);
    const evil = { ...admin, headers: { origin: "https://evil.example" } };
    expect((await send("PATCH", path, evil, { ...suspend, password: PASSWORD })).status).toBe(403);
    // A bearer token does not turn the origin check off here.
    evil.headers = { origin: "https://evil.example", authorization: "Bearer x" } as typeof evil.headers;
    const answer = await send("PATCH", path, evil, { ...suspend, password: PASSWORD });
    expect(await answer.json()).toMatchObject({ error: { code: "wrong_origin" } });
    const { organizations } = await (await send("GET", ORGANIZATIONS, admin)).json();
    expect(organizations).toMatchObject([{ id, status: "active" }]);
  });
});

describe("organization lifecycle", () => {
  it("creates, suspends, and resumes an organization", async () => {
    const admin = await newSystemAdmin();
    const created = await send("POST", ORGANIZATIONS, admin, {
      password: PASSWORD,
      name: "Acme",
      adminEmail: "ada@example.com",
    });
    const answer = await created.text();
    const token = await emailedToken("ada@example.com", "/invite");
    // The System Admin must not see the link of the first admin.
    expect(answer).not.toContain(token);
    const { id } = JSON.parse(answer) as { id: string };

    const joined = await send("POST", "/api/auth/invitation/accept", {}, { token, name: "Ada", password: TEST_PASSWORD });
    expect(joined.status).toBeLessThan(300);
    const ada = { cookie: cookieOf(joined), organization: id };
    const open = async () => (await send("GET", "/api/dashboards", ada)).status;
    expect(await open()).toBe(200);

    expect(await change(admin, id, { action: "suspend" })).toBe(200);
    expect(await open()).toBe(404);
    const list = await (await send("GET", "/api/account/organizations", ada)).json();
    expect(list).toMatchObject({ organizations: [], stopped: ["Acme"] });
    expect(await change(admin, id, { action: "resume" })).toBe(200);
    expect(await open()).toBe(200);
  });

  it("deletes an organization after 30 days, unless a System Admin stops the deletion", async () => {
    const admin = await newSystemAdmin();
    const person = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", person);
    const other = await createTestOrganization("Globex", person);
    // This person is only in the deleted organization. The System Admin is also in no other.
    const bob = await createPerson("bob");
    await addMember({ ...other, id, name: "Acme" }, bob.account, "member");
    expect(await change(admin, id, { action: "join" })).toBe(200);
    const open = async () =>
      (await send("GET", "/api/dashboards", { cookie: person.cookie, organization: id })).status;
    expect(await change(admin, id, { action: "delete", name: "Globex" })).toBe(400);
    expect(await change(admin, id, { action: "delete", name: "Acme" })).toBe(200);
    expect(await open()).toBe(404);
    // A System Admin can stop the deletion until the data is gone.
    expect(await change(admin, id, { action: "keep" })).toBe(200);
    expect(await change(admin, id, { action: "resume" })).toBe(200);
    expect(await open()).toBe(200);
    expect(await change(admin, id, { action: "delete", name: "Acme" })).toBe(200);

    const day = 24 * 60 * 60 * 1000;
    expect(await removeDeletedOrganizations(new Date(Date.now() + 29 * day))).toBe(0);
    expect(await removeDeletedOrganizations(new Date(Date.now() + 31 * day))).toBe(1);
    expect(await rowsOf(id)).toBe(0);
    expect(await (await accounts()).distinct("email")).toEqual([person.account.email, "sys@example.com"]);
    expect(await (await sessions()).countDocuments({ userId: bob.account._id })).toBe(0);
    expect(await change(admin, id, { action: "keep" })).toBe(404);
    expect(await runInOrganization(other, async () => (await dashboards()).countDocuments())).toBe(0);
    expect((await createOrganization("Acme")).id).not.toBe(id);
    const lines = (await readAudit()).reverse();
    expect(lines.map((line) => `${line.action} ${line.result}`)).toEqual([
      "add_system_admin started",
      "join_organization started",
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
    const admin = await newSystemAdmin();
    const [first, second] = [await createOrganization("Acme"), await createOrganization("Globex")];
    for (const { id, name } of [first, second]) await change(admin, id, { action: "delete", name });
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
      const entry = { by: "Dash", action: "create_organization", target: "Acme" } as const;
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
    const admin = await newSystemAdmin();
    const { id } = await createOrganization("Acme");
    await change(admin, id, { action: "delete", name: "Acme" });
    await (await organizations()).updateOne({ _id: id }, { $set: { deleteAfter: new Date().toISOString() } });
    expect(await change(admin, id, { action: "keep" })).toBe(409);
    expect(await removeDeletedOrganizations()).toBe(1);
  });

  it("invites an admin only when the organization has none", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const invite = { action: "invite_admin", email: "new@example.com" };
    expect(await change(admin, id, invite)).toBe(409);
    expect(emailsTo("new@example.com")).toEqual([]);
    const body = { password: PASSWORD, email: ada.account.email, disabled: true };
    expect((await send("PATCH", "/system/api/accounts", admin, body)).status).toBe(200);
    expect(await change(admin, id, { ...invite, email: ada.account.email })).toBe(409);
    expect(await change(admin, id, invite)).toBe(200);
    expect(emailsTo("new@example.com")).toHaveLength(1);
  });

  it("stops each session and token of a disabled account", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    const session = { cookie: ada.cookie, organization: id };
    const issued = await send("POST", "/api/api-users", session, { name: "ci", scopes: ["read"], token: {} });
    const { token } = (await issued.json()) as { token: string };
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(200);
    const set = (disabled: boolean) =>
      send("PATCH", "/system/api/accounts", admin, { password: PASSWORD, email: ada.account.email, disabled });
    await set(true);
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(401);
    expect((await send("GET", "/api/dashboards", session)).status).toBe(401);
    const signIn = { email: ada.account.email, password: TEST_PASSWORD };
    expect((await send("POST", "/api/auth/login", {}, signIn)).status).toBe(401);
    await set(false);
    expect((await send("POST", "/api/auth/login", {}, signIn)).status).toBe(200);
    expect(await accountOrganizations(ada.account._id)).toMatchObject({ organizations: [{ id }] });
  });

  it("opens only private ranges, and applies them and the limits to the next request", async () => {
    const admin = await newSystemAdmin();
    const ada = await createPerson("ada");
    const { id } = await createTestOrganization("Acme", ada);
    for (const range of ["0.0.0.0/0", "10.0.0.0/4", "8.8.8.0/24", "169.254.0.0/16", "127.0.0.0/8", "10.0.0.0"]) {
      expect(await change(admin, id, { action: "private_ranges", ranges: [range] }), range).toBe(400);
    }
    expect(await change(admin, id, { action: "private_ranges", ranges: ["10.20.0.0/16"] })).toBe(200);
    const limits = { queries: 1, jobs: 1, sources: 1, rows: 1 };
    expect(await change(admin, id, { action: "limits", limits })).toBe(200);
    const { organizations } = await (await send("GET", ORGANIZATIONS, admin)).json();
    expect(organizations).toMatchObject([{ id, privateRanges: ["10.20.0.0/16"], limits, needsAdmin: false }]);
  });
});
