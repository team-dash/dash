import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiTokens, emailTokens, invitations, sessions } from "./db.ts";
import { passwordHashOf } from "./account-email.ts";
import { authenticatePassword } from "./auth.ts";
import { signInResponse } from "./sign-in.ts";
import { currentOrganization, runInOrganization, type OrganizationRef } from "./tenancy/context.ts";
import { installEgressGuard } from "./tenancy/egress.ts";
import { accounts, inEachOrganization } from "./tenancy/accounts.ts";
import { setOrganizationSuspended } from "./tenancy/registry.ts";
import {
  TEST_PASSWORD,
  captureEmails,
  createPerson,
  createTestOrganization,
  destroyTenancy,
  emailedToken,
  emailsTo,
  send,
  useFreshTenancy,
  type TestPerson,
} from "./tenancy/test-tenancy.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";

const NEW_PASSWORD = "a new long password";

function login(email: string, password = TEST_PASSWORD): Promise<Response> {
  return send("POST", "/api/auth/login", {}, { email, password });
}

async function code(response: Response): Promise<[number, string]> {
  return [response.status, ((await response.json()) as { error: { code: string } }).error.code];
}

describe("many organizations", () => {
  let ann: TestPerson;
  let acme: OrganizationRef;

  beforeEach(async () => {
    installEgressGuard();
    await useFreshTenancy();
    ann = await createPerson("ann");
    acme = await createTestOrganization("Acme", ann);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await destroyTenancy();
  });

  async function requestReset(headers?: Record<string, string>): Promise<string> {
    const response = await send("POST", "/api/auth/password-reset/request", { headers }, { email: "Ann@example.com" });
    expect(response.status).toBe(202);
    return emailedToken("ann@example.com", "/reset-password");
  }

  it("needs the emailed link and the password before the first sign-in", async () => {
    await (await accounts()).updateOne({ _id: ann.account._id }, { $unset: { emailVerifiedAt: "" } });
    expect((await login("ann@example.com", "wrong")).status).toBe(401);
    expect(emailsTo("ann@example.com")).toEqual([]);
    const refused = await login("ann@example.com");
    expect(refused.headers.get("set-cookie")).toBeNull();
    expect(await code(refused)).toEqual([403, "email_unverified"]);

    const token = await emailedToken("ann@example.com", "/verify-email");
    const verify = (password: string) => send("POST", "/api/auth/verify-email", {}, { token, password });
    expect((await verify("wrong")).status).toBe(401);
    expect((await verify(TEST_PASSWORD)).headers.get("set-cookie")).toContain("dash_session=");
    expect(await code(await verify(TEST_PASSWORD))).toEqual([404, "link_invalid"]);
    expect((await login("ann@example.com")).status).toBe(200);
  });

  it("sets a new password one time, and stops all access from before in each organization", async () => {
    const closed = await createTestOrganization("Closed", ann);
    const session = { cookie: ann.cookie, organization: acme.id };
    const tokens: string[] = [];
    for (const organization of [acme, closed]) {
      const caller = { ...session, organization: organization.id };
      const issued = await send("POST", "/api/api-users", caller, { name: "ci", scopes: ["read"], token: {} });
      tokens.push(((await issued.json()) as { token: string }).token);
    }
    await setOrganizationSuspended(closed.id, true);

    const token = await requestReset();
    const reset = () => send("POST", "/api/auth/password-reset", {}, { token, password: NEW_PASSWORD });
    const statuses = (await Promise.all([reset(), reset()])).map((response) => response.status);
    expect(statuses.sort()).toEqual([200, 404]);

    expect((await login("ann@example.com")).status).toBe(401);
    expect((await login("ann@example.com", NEW_PASSWORD)).status).toBe(200);
    expect((await send("GET", "/api/dashboards", session)).status).toBe(401);
    expect((await send("GET", "/api/dashboards", { token: tokens[0] })).status).toBe(401);
    // The old token must also stay closed after an operator opens the organization again.
    await runInOrganization(closed, async () => {
      expect(await (await apiTokens()).countDocuments({ revokedAt: null })).toBe(0);
    });
  });

  it("starts no session for a password that changed during the check", async () => {
    const user = { id: ann.account._id };
    const passwordHash = await passwordHashOf({ _id: user.id });
    const token = await requestReset();
    expect((await send("POST", "/api/auth/password-reset", {}, { token, password: NEW_PASSWORD })).status).toBe(200);
    expect(await code(await signInResponse(user, { passwordHash }))).toEqual([401, "invalid_credentials"]);
    expect(await (await sessions()).countDocuments()).toBe(0);
  });

  it("makes a change in the other organizations when one of them has an error", async () => {
    await createTestOrganization("Globex", ann);
    const names: string[] = [];
    const change = inEachOrganization(ann.account._id, async () => {
      names.push(currentOrganization()!.name);
      if (names.length === 1) throw new Error("stopped");
    });
    await expect(change).rejects.toBeInstanceOf(AggregateError);
    expect(names.sort()).toEqual(["Acme", "Globex"]);
  });

  it("does not count an email that the email service refused", async () => {
    await (await accounts()).updateOne({ _id: ann.account._id }, { $unset: { emailVerifiedAt: "" } });
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("AUTH_EMAIL_FROM", "dash@example.com");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ message: "no" }, { status: 403 }));
    for (let index = 0; index < 6; index += 1) {
      expect(await code(await login("ann@example.com"))).toEqual([502, "email_not_sent"]);
    }
  });

  it("refuses an expired link", async () => {
    const token = await requestReset();
    await (await emailTokens()).updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const response = await send("POST", "/api/auth/password-reset", {}, { token, password: NEW_PASSWORD });
    expect(await code(response)).toEqual([404, "link_invalid"]);
  });

  it("gives the same answer for an address with no account, and sends nothing", async () => {
    const ask = (email: string) => send("POST", "/api/auth/password-reset/request", {}, { email });
    const [known, unknown] = [await ask("ann@example.com"), await ask("nobody@example.com")];
    expect([unknown.status, await unknown.text()]).toEqual([known.status, await known.text()]);
    await emailedToken("ann@example.com", "/reset-password");
    expect(emailsTo("nobody@example.com")).toEqual([]);
  });

  it("takes the address of a link only from the configuration", async () => {
    vi.stubEnv("DASH_PUBLIC_URL", "https://cloud.example.com");
    vi.stubEnv("DASH_TRUST_PROXY", "true");
    const origin = "https://cloud.example.com";
    const headers = { origin, "x-forwarded-host": "localhost:9999", "x-forwarded-proto": "http" };
    const response = await send("POST", "/api/auth/password-reset/request", { headers }, { email: "ann@example.com" });
    expect(response.status).toBe(202);
    await vi.waitFor(() => expect(emailsTo("ann@example.com")).toHaveLength(1));
    expect(emailsTo("ann@example.com")[0]).toContain(`${origin}/reset-password#`);
    expect(emailsTo("ann@example.com")[0]).not.toContain("9999");
  });

  it("limits the emails to one address, also for requests at the same time", async () => {
    const session = { cookie: ann.cookie, organization: acme.id };
    const invite = () => send("POST", "/api/invitations", session, { email: "new@example.com", role: "member" });
    const statuses = (await Promise.all(Array.from({ length: 8 }, invite))).map((response) => response.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(3);
    expect(emailsTo("new@example.com")).toHaveLength(5);
  });

  it("refuses an invitation whose link an administrator saw", async () => {
    const session = { cookie: ann.cookie, organization: acme.id };
    await send("POST", "/api/invitations", session, { email: "new@example.com", role: "member" });
    const token = await emailedToken("new@example.com", "/invite");
    // An invitation from single-organization mode has no such record.
    await runInOrganization(acme, async () => (await invitations()).updateMany({}, { $unset: { emailed: "" } }));
    const body = { token, name: "New", password: TEST_PASSWORD };
    expect((await send("POST", "/api/auth/invitation/accept", {}, body)).status).toBe(404);
  });

  it("keeps the invitation open when the email service refuses the email", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("AUTH_EMAIL_FROM", "dash@example.com");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sent = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ name: "validation_error", message: "The domain is not verified" }, { status: 403 }),
    );
    const session = { cookie: ann.cookie, organization: acme.id };
    const response = await send("POST", "/api/invitations", session, { email: "new@example.com", role: "member" });
    expect(sent).toHaveBeenCalledOnce();
    expect(await code(response)).toEqual([502, "email_not_sent"]);
    const list = await send("GET", "/api/invitations", session);
    expect(await list.text()).toContain("new@example.com");
  });
});

describe("one organization", () => {
  beforeEach(async () => {
    captureEmails();
    await useFreshAppDatabase();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await destroyAppDatabase();
  });
  const person = { email: "ada@example.com", name: "Ada", password: TEST_PASSWORD };

  it("signs a new person in with no email when verification is off", async () => {
    const response = await send("POST", "/api/auth/register", {}, person);
    expect([response.status, response.headers.get("set-cookie")]).toEqual([201, expect.stringContaining("dash_session=")]);
    const reset = await send("POST", "/api/auth/password-reset/request", {}, { email: person.email });
    expect(reset.status).toBe(404);
    expect(emailsTo(person.email)).toEqual([]);
  });

  it("does not let a person take an address that they do not own when verification is on", async () => {
    vi.stubEnv("DASH_EMAIL_VERIFICATION", "true");
    expect(await code(await send("POST", "/api/auth/register", {}, person))).toEqual([403, "email_unverified"]);
    // The owner of the address sets a password. The password of the other person then stops.
    await send("POST", "/api/auth/password-reset/request", {}, { email: person.email });
    const token = await emailedToken(person.email, "/reset-password");
    await send("POST", "/api/auth/password-reset", {}, { token, password: NEW_PASSWORD });
    expect(await authenticatePassword(person.email, TEST_PASSWORD)).toBeUndefined();
    expect((await login(person.email, NEW_PASSWORD)).status).toBe(200);
  });
});
