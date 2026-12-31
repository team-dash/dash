import { createHash, randomBytes } from "node:crypto";
import { MemoryComputeProvider } from "@dash/cloud";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as serverMetadata } from "~/app/.well-known/oauth-authorization-server/route";
import { GET as resourceMetadata } from "~/app/.well-known/oauth-protected-resource/route";
import { POST as mcpPost } from "~/app/api/cloud/gateway/mcp/route";
import {
  GET as authorizeGet,
  POST as authorizePost,
} from "~/app/api/cloud/gateway/oauth/authorize/route";
import { POST as registerPost } from "~/app/api/cloud/gateway/oauth/register/route";
import { POST as revokePost } from "~/app/api/cloud/gateway/oauth/revoke/route";
import { POST as tokenPost } from "~/app/api/cloud/gateway/oauth/token/route";
import { createAccount, findAccount } from "./accounts";
import { MongoGatewayMembership } from "./cloud-gateway-membership";
import { provisionForOrganization } from "./cloud-instances";
import { createSession, SESSION_COOKIE } from "./sessions";
import { dropTestDatabase, useTestDatabase } from "./test-db";

const ORIGIN = "https://cloud.example.test";
const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const SECRET = "gateway-test-secret-value-32bytes";
const MCP = `${ORIGIN}/api/cloud/gateway/mcp/`;

const ada = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  organization: "Analytical Engines",
  password: "correct horse battery",
};

const createdDatabases: string[] = [];
const fetchCalls: Array<{ url: string; authorization: string | null }> = [];

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

beforeEach(() => {
  useTestDatabase();
  process.env.DASH_CLOUD_INSTANCES = "true";
  process.env.DASH_CLOUD_GATEWAY = "true";
  process.env.DASH_CLOUD_GATEWAY_SECRET = SECRET;
  process.env.DASH_CLOUD_BASE_DOMAIN = "example.test";
  process.env.DASH_PUBLIC_URL = ORIGIN;
  fetchCalls.length = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    fetchCalls.push({
      url: request.url,
      authorization: request.headers.get("authorization"),
    });
    return Response.json({ jsonrpc: "2.0", id: 1, result: { ok: true } });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  const uri = process.env.DASH_CLOUD_MONGODB_URI;
  if (uri && createdDatabases.length > 0) {
    const client = new MongoClient(uri);
    try {
      await client.connect();
      for (const name of createdDatabases) {
        await client.db(name).dropDatabase();
      }
    } finally {
      await client.close();
    }
  }
  createdDatabases.length = 0;
  delete process.env.DASH_CLOUD_INSTANCES;
  delete process.env.DASH_CLOUD_GATEWAY;
  delete process.env.DASH_CLOUD_GATEWAY_SECRET;
  delete process.env.DASH_CLOUD_BASE_DOMAIN;
  delete process.env.DASH_PUBLIC_URL;
  await dropTestDatabase();
});

async function owner(email = ada.email, organization = ada.organization) {
  const created = await createAccount({ ...ada, email, organization });
  const account = await findAccount(created.accountId);
  if (!account) throw new Error("The account is missing.");
  const session = await createSession(account.account._id);
  return { account, cookie: `${SESSION_COOKIE}=${session.token}` };
}

const INSTANCE_ORGANIZATION = "0123456789abcdef";

async function seedWorkspace(
  databaseName: string,
  email: string,
  workspaceId: string,
  name: string,
) {
  const uri = process.env.DASH_CLOUD_MONGODB_URI;
  if (!uri) throw new Error("The test database URI is missing.");
  const client = new MongoClient(uri);
  try {
    await client.connect();
    // Dash stores these documents. The prefix of each id is the organization.
    const accountId = `user_${workspaceId}`;
    const database = client.db(databaseName);
    await database
      .collection<{ _id: string; status: string }>("organizations")
      .insertOne({ _id: INSTANCE_ORGANIZATION, status: "active" });
    await database.collection<{ _id: string }>("users").insertOne({
      _id: `${INSTANCE_ORGANIZATION}:${accountId}`,
      ...{ organizationId: INSTANCE_ORGANIZATION, accountId, email, name: "Owner", role: "admin" },
    });
    await database.collection<{ _id: string }>("workspaces").insertOne({
      _id: `${INSTANCE_ORGANIZATION}:${workspaceId}`,
      ...{
        organizationId: INSTANCE_ORGANIZATION,
        name,
        kind: "personal",
        ownerId: accountId,
        members: [],
        createdAt: "2026-12-28T00:00:00.000Z",
      },
    });
  } finally {
    await client.close();
  }
}

async function connect(input: {
  cookie: string;
  instanceId: string;
  workspaceId: string;
  scopes?: string;
}) {
  const registered = await registerPost(
    new Request(`${ORIGIN}/api/cloud/gateway/oauth/register/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: "none",
      }),
    }),
  );
  const client = (await registered.json()) as { client_id: string };
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "csrf-state",
    scope: input.scopes ?? "dashboard:read data:query",
    resource: MCP,
  });
  const preview = await authorizeGet(
    new Request(`${ORIGIN}/api/cloud/gateway/oauth/authorize/?${query}`, {
      headers: { cookie: input.cookie },
    }),
  );
  expect(preview.status).toBe(200);
  const approved = await authorizePost(
    new Request(`${ORIGIN}/api/cloud/gateway/oauth/authorize/`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: input.cookie,
        origin: ORIGIN,
      },
      body: JSON.stringify({
        query: `?${query}`,
        decision: "approve",
        instanceId: input.instanceId,
        workspaceId: input.workspaceId,
        scopes: (input.scopes ?? "dashboard:read data:query").split(" "),
      }),
    }),
  );
  const body = (await approved.json()) as { redirectTo: string };
  const code = new URL(body.redirectTo).searchParams.get("code");
  if (!code) throw new Error("The authorization code is missing.");
  const tokenResponse = await tokenPost(
    new Request(`${ORIGIN}/api/cloud/gateway/oauth/token/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
        client_id: client.client_id,
        resource: MCP,
      }),
    }),
  );
  const tokens = (await tokenResponse.json()) as { access_token: string; refresh_token: string };
  return { clientId: client.client_id, tokens, verifier, code };
}

function mcpRequest(token: string | undefined, body: unknown) {
  return new Request(MCP, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("cloud gateway phase 3", () => {
  test("hides the gateway when a switch is off", async () => {
    delete process.env.DASH_CLOUD_GATEWAY;
    const hidden = await mcpPost(mcpRequest(undefined, { jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(hidden.status).toBe(404);
    const metadata = await serverMetadata(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server/`),
    );
    expect(metadata.status).toBe(404);
  });

  test("publishes discovery metadata and a 401 challenge", async () => {
    const resource = await resourceMetadata(
      new Request(`${ORIGIN}/.well-known/oauth-protected-resource/`),
    );
    expect(await resource.json()).toMatchObject({
      resource: MCP,
      authorization_servers: [ORIGIN],
    });
    const server = await serverMetadata(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server/`),
    );
    expect(await server.json()).toMatchObject({
      issuer: ORIGIN,
      code_challenge_methods_supported: ["S256"],
    });
    const challenge = await mcpPost(
      mcpRequest(undefined, { jsonrpc: "2.0", id: 1, method: "ping" }),
    );
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  test("keeps organization A away from organization B and never forwards the Cloud token", async () => {
    const first = await owner();
    const second = await owner("grace@example.com", "Compilers");
    const provider = new MemoryComputeProvider();
    const prod = await provisionForOrganization(
      {
        organizationId: first.account.organization._id,
        displayName: "Hyphen Production",
        slug: "hyphen",
      },
      provider,
    );
    const other = await provisionForOrganization(
      { organizationId: second.account.organization._id, displayName: "Other", slug: "other" },
      provider,
    );
    createdDatabases.push(prod.instance.databaseName, other.instance.databaseName);
    await seedWorkspace(prod.instance.databaseName, ada.email, "ws_prod", "Production");
    await seedWorkspace(other.instance.databaseName, "grace@example.com", "ws_other", "Other");

    const grantA = await connect({
      cookie: first.cookie,
      instanceId: prod.instance.instanceId,
      workspaceId: "ws_prod",
    });
    const listed = await mcpPost(
      mcpRequest(grantA.tokens.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    const tools = (await listed.json()) as { result: { tools: Array<{ name: string }> } };
    expect(tools.result.tools.map((tool) => tool.name)).toContain("get_connected_profile");
    expect(fetchCalls).toEqual([]);

    const called = await mcpPost(
      mcpRequest(grantA.tokens.access_token, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_dashboards", arguments: {} },
      }),
    );
    expect(called.status).toBe(200);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.authorization?.startsWith("Bearer dash_gw_")).toBe(true);
    expect(fetchCalls[0]?.authorization).not.toContain(grantA.tokens.access_token);
    expect(fetchCalls[0]?.url).toContain("hyphen.example.test");
    expect(fetchCalls[0]?.url).not.toContain("?");

    fetchCalls.length = 0;
    const leaked = await mcpPost(
      new Request(`${MCP}?access_token=${grantA.tokens.access_token}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${grantA.tokens.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "list_dashboards", arguments: {} },
        }),
      }),
    );
    expect(leaked.status).toBe(200);
    expect(fetchCalls[0]?.url).not.toContain(grantA.tokens.access_token);
    expect(fetchCalls[0]?.url).not.toContain("access_token");

    const stolen = await authorizePost(
      new Request(`${ORIGIN}/api/cloud/gateway/oauth/authorize/`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: first.cookie,
          origin: ORIGIN,
        },
        body: JSON.stringify({
          query: "?response_type=code",
          decision: "approve",
          instanceId: other.instance.instanceId,
          workspaceId: "ws_other",
          scopes: ["dashboard:read"],
        }),
      }),
    );
    expect(stolen.status).toBeGreaterThanOrEqual(400);

    const grantB = await connect({
      cookie: second.cookie,
      instanceId: other.instance.instanceId,
      workspaceId: "ws_other",
    });
    fetchCalls.length = 0;
    const cross = await mcpPost(
      mcpRequest(grantA.tokens.access_token, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
    );
    const profile = (await cross.json()) as {
      result: { structuredContent: { instanceId: string } };
    };
    expect(profile.result.structuredContent.instanceId).toBe(prod.instance.instanceId);
    expect(fetchCalls).toEqual([]);

    const revoked = await revokePost(
      new Request(`${ORIGIN}/api/cloud/gateway/oauth/revoke/`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          token: grantA.tokens.access_token,
          client_id: grantA.clientId,
        }),
      }),
    );
    expect(revoked.status).toBe(200);
    const after = await mcpPost(
      mcpRequest(grantA.tokens.access_token, { jsonrpc: "2.0", id: 4, method: "ping" }),
    );
    expect(after.status).toBe(401);

    const stillB = await mcpPost(
      mcpRequest(grantB.tokens.access_token, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
    );
    const profileB = (await stillB.json()) as {
      result: { structuredContent: { instanceId: string } };
    };
    expect(profileB.result.structuredContent.instanceId).toBe(other.instance.instanceId);
  }, 20_000);

  test("issues a second grant for a second instance of the same organization", async () => {
    const first = await owner();
    const provider = new MemoryComputeProvider();
    const prod = await provisionForOrganization(
      {
        organizationId: first.account.organization._id,
        displayName: "Hyphen Production",
        slug: "hyphen",
      },
      provider,
    );
    const dev = await provisionForOrganization(
      {
        organizationId: first.account.organization._id,
        displayName: "Hyphen Development",
        slug: "hyphen-dev",
      },
      provider,
    );
    createdDatabases.push(prod.instance.databaseName, dev.instance.databaseName);
    await seedWorkspace(prod.instance.databaseName, ada.email, "ws_prod", "Production");
    await seedWorkspace(dev.instance.databaseName, ada.email, "ws_dev", "Development");
    const grantProd = await connect({
      cookie: first.cookie,
      instanceId: prod.instance.instanceId,
      workspaceId: "ws_prod",
      scopes: "dashboard:read",
    });
    const grantDev = await connect({
      cookie: first.cookie,
      instanceId: dev.instance.instanceId,
      workspaceId: "ws_dev",
      scopes: "dashboard:read",
    });
    const profileProd = await mcpPost(
      mcpRequest(grantProd.tokens.access_token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
    );
    const profileDev = await mcpPost(
      mcpRequest(grantDev.tokens.access_token, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
    );
    const prodBody = (await profileProd.json()) as {
      result: { structuredContent: { instanceId: string; profileId: string } };
    };
    const devBody = (await profileDev.json()) as {
      result: { structuredContent: { instanceId: string; profileId: string } };
    };
    expect(prodBody.result.structuredContent.instanceId).toBe(prod.instance.instanceId);
    expect(devBody.result.structuredContent.instanceId).toBe(dev.instance.instanceId);
    expect(prodBody.result.structuredContent.profileId).not.toBe(
      devBody.result.structuredContent.profileId,
    );
  }, 20_000);

  test("gives no workspace of an instance with two organizations, also while one is suspended", async () => {
    const { account } = await owner();
    const { instance } = await provisionForOrganization(
      { organizationId: account.organization._id, displayName: "Prod", slug: "two-orgs" },
      new MemoryComputeProvider(),
    );
    createdDatabases.push(instance.databaseName);
    await seedWorkspace(instance.databaseName, ada.email, "ws_prod", "Production");
    const membership = new MongoGatewayMembership();
    expect(await membership.listWorkspaces(instance, ada.email)).toHaveLength(1);
    const client = await new MongoClient(process.env.DASH_CLOUD_MONGODB_URI ?? "").connect();
    try {
      const organizations = client
        .db(instance.databaseName)
        .collection<{ _id: string; status: string }>("organizations");
      await organizations.insertOne({ _id: "fedcba9876543210", status: "active" });
      expect(await membership.listWorkspaces(instance, ada.email)).toEqual([]);
      await organizations.updateOne(
        { _id: INSTANCE_ORGANIZATION },
        { $set: { status: "suspended" } },
      );
      expect(await membership.workspaceAccess(instance, ada.email, "ws_prod")).toBeUndefined();
    } finally {
      await client.close();
    }
  });
});
