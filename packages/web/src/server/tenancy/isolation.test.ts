import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiTokens, dashboards, datasets, oauthClients, users, workspaces } from "../db.ts";
import { LastAdminError, listMembers, removeMember } from "../services/members.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { installEgressGuard } from "./egress.ts";
import { setOrganizationSuspended } from "./registry.ts";
import { withRequestTenant } from "./request.ts";
import { routeClass } from "./routes.ts";
import {
  TEST_PASSWORD,
  createPerson,
  createTestOrganization,
  destroyTenancy,
  emailedToken,
  send,
  serverRoutes,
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

async function invite(session: Caller, email: string, role = "member"): Promise<string> {
  const answer = await (await send("POST", "/api/invitations", session, { email, role })).text();
  const token = await emailedToken(email, "/invite");
  // The administrator must not see the link. It proves who owns the address.
  expect(answer).not.toContain(token);
  return token;
}

beforeEach(async () => {
  installEgressGuard();
  await useFreshTenancy();
  [acme, globex] = [await tenant("acme"), await tenant("globex")];
});
afterEach(destroyTenancy);

describe("isolation between organizations", () => {
  it("refuses a person who is not a member, on each route of an organization", async () => {
    const callers: Caller[] = [
      { cookie: "dash_session=unknown", organization: acme.organization.id },
      { ...globex.session, organization: acme.organization.id },
      { organization: acme.organization.id },
    ];
    const open: string[] = [];
    let checked = 0;
    for (const route of serverRoutes()) {
      const path = route.path.replace(/\$\w+/g, "x");
      for (const method of Object.keys(route.handlers)) {
        if (routeClass(path, method) !== "organization") continue;
        const body = ["GET", "HEAD", "DELETE"].includes(method) ? undefined : {};
        for (const caller of callers) {
          const { status } = await send(method, path, caller, body);
          checked += 1;
          if (status !== 401 && status !== 404) open.push(`${method} ${path}: ${status}`);
        }
      }
    }
    expect(open).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  });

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
});

it("refuses a data source that names a database of Dash", async () => {
  const config = { kind: "mongodb", connectionString: process.env.MONGODB_URI };
  const response = await send("POST", "/api/data-sources", acme.session, { name: "x", description: "", config });
  expect([response.status, await response.text()]).toEqual([400, expect.stringContaining("belongs to Dash")]);
});

describe("one person in two organizations", () => {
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
  });
});

it("completes a join that stopped after its first write", async () => {
  const token = await invite(acme.session, "globex@example.com");
  const { _id, email, name } = globex.person.account;
  await runInOrganization(acme.organization, async () => {
    await (await users()).insertOne({ _id, accountId: _id, email, name, role: "member", createdAt: "2026-01-01T00:00:00.000Z" });
  });
  await read(await send("POST", "/api/auth/invitation/accept", globex.person, { token, join: true }), 201);
  const list = await (await send("GET", "/api/account/organizations", globex.person)).text();
  expect(list).toContain(acme.organization.id);
});

it("does not accept an owner invite on a server that Dash Cloud does not manage", async () => {
  const body = { token: "x", email: "someone@example.com", name: "Someone", password: TEST_PASSWORD };
  expect((await send("POST", "/api/auth/owner-invite", {}, body)).status).toBe(403);
});

describe("member removal", () => {
  it("stops all access in one organization and keeps the other", async () => {
    const invitation = await invite(acme.session, "globex@example.com");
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
    const token = await invite(acme.session, "globex@example.com", "admin");
    await read(await send("POST", "/api/auth/invitation/accept", globex.person, { token, join: true }), 201);
    const second = { cookie: globex.person.cookie, organization: acme.organization.id };
    const ids = [globex.person.account._id, acme.person.account._id];
    // Each request comes two times, as after a double click.
    const statuses = await Promise.all(
      [...ids, ...ids].map(async (id) => (await send("DELETE", `/api/members/${id}`, id === ids[0] ? acme.session : second)).status),
    );
    const admins = await runInOrganization(acme.organization, async () =>
      (await users()).find({ role: "admin", removing: { $exists: false } }).map((row) => row._id).toArray(),
    );
    expect(admins.length).toBeGreaterThanOrEqual(1);
    // A person whose removal succeeded is not a member.
    for (const id of admins) expect([statuses[ids.indexOf(id)], statuses[ids.indexOf(id) + 2]]).not.toContain(200);
  });

  it("continues a removal that stopped, but does not remove the last admin", async () => {
    const id = acme.person.account._id;
    await runInOrganization(acme.organization, async () => {
      await (await users()).updateOne({ _id: id }, { $set: { removing: "started" } });
      expect((await listMembers()).map((member) => member.id)).toEqual([id]);
      await expect(removeMember(id, "other")).rejects.toBeInstanceOf(LastAdminError);
    });
    expect((await send("GET", "/api/members", acme.session)).status).toBe(200);
  });

  it.each([
    ["removal", "DELETE", undefined],
    ["demotion", "PATCH", { role: "member" }],
  ])("stops the invitations of an admin after a %s", async (_name, method, body) => {
    const joining = await invite(acme.session, "globex@example.com", "admin");
    await read(await send("POST", "/api/auth/invitation/accept", globex.person, { token: joining, join: true }), 201);
    const second = { cookie: globex.person.cookie, organization: acme.organization.id };
    const token = await invite(second, "alternate@example.com", "admin");
    await read(await send(method, `/api/members/${globex.person.account._id}`, acme.session, body));
    const accepted = await send("POST", "/api/auth/invitation/accept", {}, { token, name: "Alternate", password: TEST_PASSWORD });
    expect(accepted.status).toBeGreaterThanOrEqual(400);
    const { members } = await read<{ members: { email: string }[] }>(await send("GET", "/api/members", acme.session));
    expect(members.map((member) => member.email)).not.toContain("alternate@example.com");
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
    // Dash deletes a client only when no person approved it.
    expect(await (await oauthClients()).findOne({ _id: client.client_id })).not.toHaveProperty("unusedUntil");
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

describe("a write from a different site", () => {
  const rename = (headers: Record<string, string>) =>
    send("POST", "/api/dashboards", { ...acme.session, headers }, { name: "x" });

  it.each([
    ["a sibling site", { origin: "https://docs.dash.io" }],
    ["a sibling site that the browser reports", { origin: "http://localhost:3000", "sec-fetch-site": "same-site" }],
    ["a page that hides its origin", { origin: "null" }],
  ])("is refused for %s", async (_name, headers) => {
    const response = await rename(headers);
    expect([response.status, await response.text()]).toEqual([403, expect.stringContaining("wrong_origin")]);
  });

  it.each(["/API/auth/login", "/%61pi/auth/login", "/System/api/session", "/%2561pi/auth/login", "//api/auth/login"])(
    "is refused at %s, which the router reads as a protected path",
    async (path) => {
      const next = vi.fn();
      const request = new Request(`http://localhost:3000${path}`, {
        method: "POST",
        headers: { host: "localhost:3000", origin: "https://evil.example" },
      });
      expect((await withRequestTenant(request, next))?.status).toBe(404);
      expect(next).not.toHaveBeenCalled();
    },
  );

  it("is refused when a session request has no origin", async () => {
    const response = await send("POST", "/api/dashboards", { ...acme.session, noOrigin: true }, { name: "x" });
    expect(response.status).toBe(403);
  });

  it("does not sign a person in to a different account", async () => {
    const caller = { headers: { origin: "https://evil.example" } };
    const response = await send("POST", "/api/auth/login", caller, { email: "acme@example.com", password: TEST_PASSWORD });
    expect([response.status, response.headers.get("set-cookie")]).toEqual([403, null]);
  });

  it("lets a token write with no origin", async () => {
    const token = await newToken(acme.session);
    expect((await send("POST", "/api/dashboards", { token, noOrigin: true }, { name: "x" })).status).toBe(201);
  });
});
