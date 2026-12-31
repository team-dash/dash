import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiTokens, dashboards, datasets, getDb, users, workspaces } from "../db.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { setOrganizationSuspended } from "./registry.ts";
import {
  TEST_PASSWORD,
  createPerson,
  createTestOrganization,
  destroyTenancy,
  send,
  useFreshTenancy,
  type Caller,
  type TestPerson,
} from "./test-tenancy.ts";

interface Tenant {
  person: TestPerson;
  organization: OrganizationRef;
  /** A browser session of the person, in this organization. */
  session: Caller;
}

let acme: Tenant;
let globex: Tenant;

async function tenant(name: string): Promise<Tenant> {
  const person = await createPerson(name);
  const organization = await createTestOrganization(name, person);
  return { person, organization, session: { cookie: person.cookie, organization: organization.id } };
}

async function read<T>(response: Response, status = 200): Promise<T> {
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as T;
}

async function newDashboard(session: Caller, name: string): Promise<string> {
  const { dashboard } = await read<{ dashboard: { id: string } }>(
    await send("POST", "/api/dashboards", session, { name }),
    201,
  );
  return dashboard.id;
}

async function newToken(session: Caller): Promise<string> {
  const issued = await read<{ token: string }>(
    await send("POST", "/api/api-users", session, { name: "ci", scopes: ["read", "write"], token: {} }),
    201,
  );
  return issued.token;
}

beforeEach(async () => {
  await useFreshTenancy();
  [acme, globex] = [await tenant("acme"), await tenant("globex")];
});
afterEach(destroyTenancy);

describe("isolation between organizations", () => {
  it("hides the data of a different organization from a session and from a token", async () => {
    const id = await newDashboard(acme.session, "Acme revenue");
    const token = await newToken(globex.session);
    for (const caller of [globex.session, { token }]) {
      const list = await read<{ dashboards: unknown[] }>(await send("GET", "/api/dashboards", caller));
      expect(list.dashboards).toEqual([]);
      expect((await send("GET", `/api/dashboards/${id}`, caller)).status).toBe(404);
      expect((await send("DELETE", `/api/dashboards/${id}`, caller)).status).toBe(404);
    }
    expect((await send("GET", `/api/dashboards/${id}`, acme.session)).status).toBe(200);
  });

  it("gives one answer for no membership, a suspended organization, and an unknown organization", async () => {
    const other = { cookie: globex.person.cookie, organization: acme.organization.id };
    const noMember = await send("GET", "/api/dashboards", other);
    await setOrganizationSuspended(acme.organization.id, true);
    const suspended = await send("GET", "/api/dashboards", acme.session);
    const unknown = await send("GET", "/api/dashboards", { ...other, organization: "0123456789abcdef" });
    const answers = await Promise.all([noMember, suspended, unknown].map(async (r) => [r.status, await r.json()]));
    expect(answers[0]![0]).toBe(404);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("asks a signed-in person to name an organization, and tells a visitor nothing", async () => {
    const named = await send("GET", "/api/auth/me", { cookie: acme.person.cookie });
    expect([named.status, (await named.json()).error.code]).toEqual([400, "organization_required"]);
    for (const caller of [
      { organization: acme.organization.id },
      { cookie: "dash_session=not-a-session", organization: acme.organization.id },
      { cookie: "dash_session=not-a-session", organization: "0123456789abcdef" },
    ]) {
      expect((await send("GET", "/api/auth/me", caller)).status).toBe(401);
    }
  });

  it("does not accept a token with the id of a different organization", async () => {
    const token = await newToken(acme.session);
    expect(token).toContain(`o${acme.organization.id}_`);
    const moved = token.replace(acme.organization.id, globex.organization.id);
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(200);
    expect((await send("GET", "/api/dashboards", { token: moved })).status).toBe(401);
    expect((await send("GET", "/api/dashboards", { token, organization: globex.organization.id })).status).toBe(403);
    await setOrganizationSuspended(acme.organization.id, true);
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(401);
  });

  it("keeps the metadata challenge when an MCP request has no valid token", async () => {
    for (const caller of [{}, { cookie: acme.person.cookie, organization: acme.organization.id }]) {
      const response = await send("POST", "/mcp", caller, {});
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
  });

  it("refuses a database that belongs to a different organization", async () => {
    const wrong = { ...acme.organization, id: "0123456789abcdef" };
    await expect(runInOrganization(wrong, () => getDb())).rejects.toThrow(/does not belong/);
  });
});

describe("connections", () => {
  it.each([
    ["a native driver", { kind: "db2", host: "db.example.com", port: 50000, database: "d", username: "u", password: "p" }],
    ["a Dash database", { kind: "mongodb", connectionString: process.env.MONGODB_URI }],
  ])("refuses %s", async (_name, config) => {
    const settings = config.kind === "mongodb" ? { ...config, connectionString: process.env.MONGODB_URI } : config;
    const response = await send("POST", "/api/data-sources", acme.session, { name: "x", description: "", config: settings });
    const body = await response.text();
    expect(response.status, body).toBe(400);
    expect(body).toMatch(/not available on a server|belongs to Dash/);
  });
});

describe("one person in two organizations", () => {
  async function invite(session: Caller, email: string, role = "member"): Promise<string> {
    const issued = await read<{ token: string }>(await send("POST", "/api/invitations", session, { email, role }), 201);
    return issued.token;
  }

  it("signs in once, lists both, and has a separate role in each", async () => {
    const token = await invite(globex.session, "acme@example.com");
    // The same email with no session joins nobody, and does not use the invitation.
    const stranger = await send("POST", "/api/auth/invitation/accept", {}, { token, name: "x", password: TEST_PASSWORD });
    expect([stranger.status, (await stranger.json()).error.code]).toEqual([409, "sign_in_required"]);
    const wrongPerson = await send("POST", "/api/auth/invitation/accept", globex.person, { token, join: true });
    expect(wrongPerson.status).toBe(409);
    await read(await send("POST", "/api/auth/invitation/accept", acme.person, { token, join: true }), 201);

    const login = await send("POST", "/api/auth/login", {}, { email: "acme@example.com", password: TEST_PASSWORD });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const { organizations } = await read<{ organizations: { name: string; role: string }[] }>(
      await send("GET", "/api/account/organizations", { cookie }),
    );
    expect(organizations.map(({ name, role }) => [name, role])).toEqual([
      ["acme", "admin"],
      ["globex", "member"],
    ]);
    expect((await send("GET", "/api/members", { cookie, organization: acme.organization.id })).status).toBe(200);
    expect((await send("GET", "/api/invitations", { cookie, organization: globex.organization.id })).status).toBe(403);
  });

  it("creates an account from an invitation for a new person", async () => {
    const token = await invite(acme.session, "new@example.com");
    const accepted = await send("POST", "/api/auth/invitation/accept", {}, { token, name: "New", password: TEST_PASSWORD });
    const cookie = accepted.headers.get("set-cookie")!.split(";")[0]!;
    await read(accepted, 201);
    const me = await read<{ user: { role: string } }>(
      await send("GET", "/api/auth/me", { cookie, organization: acme.organization.id }),
    );
    expect(me.user.role).toBe("member");
    const row = await runInOrganization(acme.organization, async () => (await users()).findOne({ email: "new@example.com" }));
    expect(row?.passwordHash).toBe("");
  });
});

describe("registration", () => {
  it.each(["/api/auth/register", "/api/auth/owner-invite"])("is closed at %s", async (path) => {
    const body = { token: "x", email: "someone@example.com", name: "Someone", password: TEST_PASSWORD };
    expect((await send("POST", path, {}, body)).status).toBe(403);
  });
});

describe("member removal", () => {
  it("stops all access in one organization and keeps the other", async () => {
    const { token: invitation } = await read<{ token: string }>(
      await send("POST", "/api/invitations", acme.session, { email: "globex@example.com", role: "member" }),
      201,
    );
    await read(await send("POST", "/api/auth/invitation/accept", globex.person, { token: invitation, join: true }), 201);
    const id = globex.person.account._id;
    const inAcme = { cookie: globex.person.cookie, organization: acme.organization.id };
    const dashboardId = await newDashboard(inAcme, "Private notes");
    const token = await newToken(inAcme);

    expect((await send("DELETE", `/api/members/${id}`, inAcme)).status).toBe(403);
    await read(await send("DELETE", `/api/members/${id}`, acme.session));

    expect((await send("GET", "/api/dashboards", inAcme)).status).toBe(404);
    expect((await send("GET", "/api/dashboards", { token })).status).toBe(401);
    expect((await send("GET", "/api/dashboards", globex.session)).status).toBe(200);
    await runInOrganization(acme.organization, async () => {
      expect(await (await apiTokens()).countDocuments({ userId: id, revokedAt: null })).toBe(0);
      expect(await (await datasets()).countDocuments({ createdBy: id })).toBe(0);
      // The admins receive the personal workspace and its dashboards.
      const dashboard = await (await dashboards()).findOne({ _id: dashboardId });
      expect(await (await workspaces()).findOne({ _id: dashboard!.workspaceId })).toMatchObject({
        kind: "shared",
        ownerId: null,
      });
    });
  });

  it("does not remove the last admin when two admins remove each other", async () => {
    const { token } = await read<{ token: string }>(
      await send("POST", "/api/invitations", acme.session, { email: "globex@example.com", role: "admin" }),
      201,
    );
    await read(await send("POST", "/api/auth/invitation/accept", globex.person, { token, join: true }), 201);
    const second = { cookie: globex.person.cookie, organization: acme.organization.id };
    await Promise.all([
      send("DELETE", `/api/members/${globex.person.account._id}`, acme.session),
      send("DELETE", `/api/members/${acme.person.account._id}`, second),
    ]);
    const admins = await runInOrganization(acme.organization, async () =>
      (await users()).countDocuments({ role: "admin", accountState: { $ne: "pending" } }),
    );
    expect(admins).toBeGreaterThanOrEqual(1);
  });
});

describe("OAuth connection", () => {
  it("binds the code and the tokens to the selected organization", async () => {
    const redirectUri = "http://127.0.0.1:9999/callback";
    const client = await read<{ client_id: string }>(
      await send("POST", "/oauth/register", {}, {
        client_name: "Agent",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
      201,
    );
    const verifier = "v".repeat(64);
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      scope: "read mcp",
    });
    // The person sees the client before the choice of an organization.
    expect((await send("GET", `/api/oauth/authorize?${query}`, acme.person)).status).toBe(200);
    const approval = { query: query.toString(), name: "Agent", decision: "approve", role: "data_analyst" };
    expect((await send("POST", "/api/oauth/authorize", { cookie: acme.person.cookie }, approval)).status).toBe(400);
    const approved = await read<{ redirectTo: string }>(await send("POST", "/api/oauth/authorize", acme.session, approval));
    const code = new URL(approved.redirectTo).searchParams.get("code")!;
    const exchange = (value: string) =>
      send("POST", "/oauth/token", {}, {
        grant_type: "authorization_code",
        code: value,
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      });
    expect((await exchange(code.replace(acme.organization.id, globex.organization.id))).status).toBe(400);
    const tokens = await read<{ access_token: string; refresh_token: string }>(await exchange(code));
    expect(tokens.access_token).toContain(`o${acme.organization.id}_`);
    // The MCP tools run in the same organization, and their links name it.
    await newDashboard(acme.session, "Acme revenue");
    const call = await send(
      "POST",
      "/mcp",
      { token: tokens.access_token, headers: { accept: "application/json, text/event-stream" } },
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_dashboards", arguments: {} } },
    );
    const answer = await call.text();
    expect(call.status, answer).toBe(200);
    expect(answer).toContain("Acme revenue");
    expect(answer).toContain(acme.organization.id);
    const refreshed = await send("POST", "/oauth/token", {}, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    });
    expect(refreshed.status).toBe(200);
  });
});
