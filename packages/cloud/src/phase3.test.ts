import { describe, expect, it } from "vitest";
import {
  mintGatewayCredential,
  verifyGatewayCredential,
} from "./gateway-credential.ts";
import { handleGatewayMcp, type GatewayTransport } from "./gateway.ts";
import { MemoryGatewayMembership, MemoryGatewayOAuthStore } from "./gateway-memory.ts";
import {
  approveGatewayAuthorization,
  checkGatewayAuthorizationRequest,
  gatewayRevokeRequest,
  gatewayTokenRequest,
  registerGatewayClient,
} from "./gateway-oauth.ts";
import { MemoryGatewayRateLimiter } from "./gateway-rate-limit.ts";
import { GATEWAY_MCP_TOOLS } from "./gateway-tools.ts";
import type { CloudInstance } from "./types.ts";
import type { GatewayAuditRecord, GatewayAuditStore } from "./gateway.ts";

const ORIGIN = "https://cloud.example.test";
const CALLBACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const SECRET = "gateway-test-secret-value-32bytes";
const MCP = `${ORIGIN}/api/cloud/gateway/mcp/`;

async function pkce() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
  return { verifier, challenge };
}

function instance(overrides: Partial<CloudInstance> = {}): CloudInstance {
  return {
    instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    organizationId: "org_a",
    displayName: "Hyphen Production",
    slug: "hyphen",
    hostname: "hyphen.example.test",
    hostnameReleasedAt: null,
    provider: "memory",
    size: "basic",
    image: "dash",
    appVersion: "0.0.0",
    previousSize: null,
    previousImage: null,
    previousAppVersion: null,
    databaseName: "dash_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    secretRef: "secret:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    desiredStatus: "active",
    observedStatus: "active",
    plan: "pro",
    upgradePolicy: "manual",
    ownerInviteHash: null,
    ownerInviteExpiresAt: null,
    ownerInviteUsedAt: null,
    lastActiveAt: null,
    deletedAt: null,
    deleteAfter: null,
    deleteClaimedAt: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

class MemoryAudit implements GatewayAuditStore {
  readonly records: GatewayAuditRecord[] = [];
  async append(record: GatewayAuditRecord): Promise<void> {
    this.records.push(record);
  }
}

class RecordingTransport implements GatewayTransport {
  readonly calls: Array<{ instanceId: string; authorization: string | null; body: string }> = [];
  wakes: string[] = [];
  next: Response = Response.json({ jsonrpc: "2.0", id: 1, result: { ok: true } });

  async wake(instanceId: string): Promise<void> {
    this.wakes.push(instanceId);
  }

  async call(row: CloudInstance, request: Request): Promise<Response> {
    this.calls.push({
      instanceId: row.instanceId,
      authorization: request.headers.get("authorization"),
      body: await request.text(),
    });
    return this.next;
  }
}

async function setup(scopes = "dashboard:read data:query dashboard:write dataset:export") {
  const store = new MemoryGatewayOAuthStore();
  const membership = new MemoryGatewayMembership();
  const transport = new RecordingTransport();
  const audit = new MemoryAudit();
  const prod = instance();
  const other = instance({
    instanceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    organizationId: "org_b",
    displayName: "Other",
    slug: "other",
    hostname: "other.example.test",
    databaseName: "dash_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  });
  membership.setOwner("acct_a", "org_a", "ada@example.com");
  membership.setOwner("acct_b", "org_b", "grace@example.com");
  membership.setInstance(prod);
  membership.setInstance(other);
  membership.setMember(prod.instanceId, {
    email: "ada@example.com",
    workspaces: [{ workspaceId: "ws_prod", name: "Production", role: "owner" }],
  });
  membership.setMember(other.instanceId, {
    email: "grace@example.com",
    workspaces: [{ workspaceId: "ws_other", name: "Other", role: "owner" }],
  });

  const registered = await registerGatewayClient(store, {
    client_name: "ChatGPT",
    redirect_uris: [CALLBACK],
    token_endpoint_auth_method: "none",
  });
  const clientId = String(registered.body.client_id);
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "csrf-state",
    scope: scopes,
    resource: MCP,
  });
  const checked = await checkGatewayAuthorizationRequest(store, query, ORIGIN);
  if (!checked.ok) throw new Error(checked.message);
  const redirect = await approveGatewayAuthorization({
    store,
    request: checked.request,
    accountId: "acct_a",
    organizationId: "org_a",
    instanceId: prod.instanceId,
    workspaceId: "ws_prod",
    scopes: checked.request.requestedScopes.length
      ? checked.request.requestedScopes
      : ["dashboard:read"],
  });
  const code = new URL(redirect).searchParams.get("code")!;
  const tokenResponse = await gatewayTokenRequest(
    store,
    new Request(`${ORIGIN}/api/cloud/gateway/oauth/token/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
        client_id: clientId,
        resource: MCP,
      }),
    }),
    ORIGIN,
  );
  const tokens = tokenResponse.body as { access_token: string; refresh_token: string };
  const deps = {
    instancesSwitch: "true",
    gatewaySwitch: "true",
    secret: SECRET,
    origin: ORIGIN,
    store,
    membership,
    transport,
    rateLimiter: new MemoryGatewayRateLimiter(),
    audit,
  };
  return { store, membership, transport, audit, deps, tokens, clientId, verifier, code, prod, other };
}

function mcpRequest(accessToken: string | undefined, body: unknown): Request {
  return new Request(MCP, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("cloud gateway phase 3", () => {
  it("hides the gateway when either switch is off", async () => {
    const { deps, tokens } = await setup();
    const off = await handleGatewayMcp(mcpRequest(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "ping" }), {
      ...deps,
      gatewaySwitch: undefined,
    });
    expect(off.status).toBe(404);
  });

  it("returns a 401 challenge when the token is missing", async () => {
    const { deps } = await setup();
    const response = await handleGatewayMcp(
      mcpRequest(undefined, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      deps,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("lists tools from the catalog without waking the instance", async () => {
    const { deps, tokens, transport } = await setup("dashboard:read");
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
      deps,
    );
    const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
    const names = body.result.tools.map((tool) => tool.name);
    expect(names).toContain("list_dashboards");
    expect(names).toContain("get_connected_profile");
    expect(names).not.toContain("query_data");
    expect(names).not.toContain("create_dashboard");
    expect(transport.wakes).toEqual([]);
    expect(transport.calls).toEqual([]);
  });

  it("never forwards the external bearer token to the instance", async () => {
    const { deps, tokens, transport } = await setup();
    transport.next = new Response("event: message\ndata: {}\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_dashboards", arguments: {} },
      }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(transport.calls).toHaveLength(1);
    const forwarded = transport.calls[0]?.authorization ?? "";
    expect(forwarded.startsWith("Bearer dash_gw_")).toBe(true);
    expect(forwarded).not.toContain(tokens.access_token);
    expect(JSON.stringify(transport.calls)).not.toContain(tokens.access_token);
  });

  it("refuses a token for organization A on an organization B instance", async () => {
    const { deps, tokens, store, other, transport } = await setup();
    const grant = [...store.grants.values()][0];
    if (!grant) throw new Error("The grant is missing.");
    grant.instanceId = other.instanceId;
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_dashboards", arguments: {} },
      }),
      deps,
    );
    expect(response.status).toBe(404);
    expect(transport.calls).toEqual([]);
  });

  it("enforces scopes before it wakes the instance", async () => {
    const { deps, tokens, transport } = await setup("dashboard:read");
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "query_data", arguments: { dataSourceId: "src" } },
      }),
      deps,
    );
    expect(response.status).toBe(403);
    expect(transport.wakes).toEqual([]);
  });

  it("stops a revoked token and an expired token", async () => {
    const { deps, tokens, store, clientId } = await setup();
    const revoke = await gatewayRevokeRequest(
      store,
      new Request(`${ORIGIN}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.access_token, client_id: clientId }),
      }),
    );
    expect(revoke.status).toBe(200);
    const revoked = await handleGatewayMcp(
      mcpRequest(tokens.access_token, { jsonrpc: "2.0", id: 5, method: "ping" }),
      deps,
    );
    expect(revoked.status).toBe(401);

    const fresh = await setup();
    const grant = [...fresh.store.grants.values()][0];
    if (!grant) throw new Error("The grant is missing.");
    grant.accessExpiresAt = "2020-01-01T00:00:00.000Z";
    const expired = await handleGatewayMcp(
      mcpRequest(fresh.tokens.access_token, { jsonrpc: "2.0", id: 6, method: "ping" }),
      fresh.deps,
    );
    expect(expired.status).toBe(401);
  });

  it("keeps two grants for two instances of one organization", async () => {
    const first = await setup();
    const secondInstance = instance({
      instanceId: "cccccccccccccccccccccccccccccccc",
      displayName: "Hyphen Development",
      slug: "hyphen-dev",
      hostname: "hyphen-dev.example.test",
      databaseName: "dash_cccccccccccccccccccccccccccccccc",
    });
    first.membership.setInstance(secondInstance);
    first.membership.setMember(secondInstance.instanceId, {
      email: "ada@example.com",
      workspaces: [{ workspaceId: "ws_dev", name: "Development", role: "owner" }],
    });
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: first.clientId,
      redirect_uri: CALLBACK,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "second",
      scope: "dashboard:read",
      resource: MCP,
    });
    const checked = await checkGatewayAuthorizationRequest(first.store, query, ORIGIN);
    if (!checked.ok) throw new Error(checked.message);
    const redirect = await approveGatewayAuthorization({
      store: first.store,
      request: checked.request,
      accountId: "acct_a",
      organizationId: "org_a",
      instanceId: secondInstance.instanceId,
      workspaceId: "ws_dev",
      scopes: ["dashboard:read"],
    });
    const tokenResponse = await gatewayTokenRequest(
      first.store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: new URL(redirect).searchParams.get("code")!,
          code_verifier: verifier,
          redirect_uri: CALLBACK,
          client_id: first.clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
    );
    const secondToken = String(tokenResponse.body.access_token);
    const profileA = await handleGatewayMcp(
      mcpRequest(first.tokens.access_token, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
      first.deps,
    );
    const profileB = await handleGatewayMcp(
      mcpRequest(secondToken, {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "get_connected_profile", arguments: {} },
      }),
      first.deps,
    );
    const a = (await profileA.json()) as { result: { structuredContent: { instanceId: string; profileId: string } } };
    const b = (await profileB.json()) as { result: { structuredContent: { instanceId: string; profileId: string } } };
    expect(a.result.structuredContent.instanceId).toBe(first.prod.instanceId);
    expect(b.result.structuredContent.instanceId).toBe(secondInstance.instanceId);
    expect(a.result.structuredContent.profileId).not.toBe(b.result.structuredContent.profileId);
  });

  it("rejects PKCE downgrade, a reused code, and an unregistered redirect", async () => {
    const store = new MemoryGatewayOAuthStore();
    const registered = await registerGatewayClient(store, {
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
    });
    const clientId = String(registered.body.client_id);
    const { challenge, verifier } = await pkce();
    const plain = await checkGatewayAuthorizationRequest(
      store,
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_challenge: challenge,
        code_challenge_method: "plain",
        state: "s",
      }),
      ORIGIN,
    );
    expect(plain.ok).toBe(false);
    const badRedirect = await checkGatewayAuthorizationRequest(
      store,
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: "https://evil.example/callback",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "s",
      }),
      ORIGIN,
    );
    expect(badRedirect.ok).toBe(false);
    expect(badRedirect.ok === false && badRedirect.redirectTo).toBeUndefined();

    const checked = await checkGatewayAuthorizationRequest(
      store,
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: CALLBACK,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "s",
        resource: MCP,
      }),
      ORIGIN,
    );
    if (!checked.ok) throw new Error(checked.message);
    const redirect = await approveGatewayAuthorization({
      store,
      request: checked.request,
      accountId: "acct_a",
      organizationId: "org_a",
      instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      workspaceId: "ws_prod",
      scopes: ["dashboard:read"],
    });
    const code = new URL(redirect).searchParams.get("code")!;
    const first = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: CALLBACK,
          client_id: clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
    );
    expect(first.status).toBe(200);
    const second = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: CALLBACK,
          client_id: clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
    );
    expect(second.status).toBe(400);
    const grant = [...store.grants.values()][0];
    expect(grant?.revokedAt).toBeTruthy();

    const missingRedirect = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
    );
    expect(missingRedirect.status).toBe(400);
  });

  it("refuses a refresh after the membership recheck fails", async () => {
    const { store, tokens, clientId } = await setup();
    const refused = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
      new Date(),
      async () => false,
    );
    expect(refused.status).toBe(400);
    const grant = [...store.grants.values()][0];
    expect(grant?.revokedAt).toBeTruthy();
  });

  it("binds an internal credential to one instance and rejects expiry", async () => {
    const token = await mintGatewayCredential({
      secret: SECRET,
      instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      organizationId: "org_a",
      workspaceId: "ws_prod",
      accountId: "acct_a",
      email: "ada@example.com",
      scopes: ["dashboard:read"],
      now: 1_000,
      ttlMs: 1_000,
    });
    expect(
      await verifyGatewayCredential({
        token,
        secret: SECRET,
        instanceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        now: 1_500,
      }),
    ).toBeUndefined();
    expect(
      await verifyGatewayCredential({
        token,
        secret: SECRET,
        instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        now: 3_000,
      }),
    ).toBeUndefined();
    expect(
      await verifyGatewayCredential({
        token,
        secret: SECRET,
        instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        now: 1_500,
      }),
    ).toMatchObject({ aud: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", wks: "ws_prod" });
  });

  it("refreshes a grant and refuses a request with no resource", async () => {
    const { store, tokens, clientId } = await setup();
    const missing = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: clientId,
        }),
      }),
      ORIGIN,
    );
    expect(missing.status).toBe(400);
    const refreshed = await gatewayTokenRequest(
      store,
      new Request(`${ORIGIN}/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: tokens.refresh_token,
          client_id: clientId,
          resource: MCP,
        }),
      }),
      ORIGIN,
    );
    expect(refreshed.status).toBe(200);
    expect(String(refreshed.body.access_token).startsWith("dash_cloud_at_")).toBe(true);
  });

  it("gives every gateway tool an object input schema", () => {
    for (const tool of GATEWAY_MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.properties).toBeTypeOf("object");
    }
  });

  it("refuses a resource call without dashboard:read and does not wake the instance", async () => {
    const { deps, tokens, transport } = await setup("data:query");
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, {
        jsonrpc: "2.0",
        id: 9,
        method: "resources/read",
        params: { uri: "ui://dash/view" },
      }),
      deps,
    );
    expect(response.status).toBe(403);
    expect(transport.wakes).toEqual([]);
    expect(transport.calls).toEqual([]);
  });

  it("refuses a prompt call without data:query and does not wake the instance", async () => {
    const { deps, tokens, transport } = await setup("dashboard:read");
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, {
        jsonrpc: "2.0",
        id: 10,
        method: "prompts/get",
        params: { name: "data_manager" },
      }),
      deps,
    );
    expect(response.status).toBe(403);
    expect(transport.wakes).toEqual([]);
  });

  it("does not wake the instance for an unknown method", async () => {
    const { deps, tokens, transport } = await setup();
    const response = await handleGatewayMcp(
      mcpRequest(tokens.access_token, { jsonrpc: "2.0", id: 11, method: "completion/complete" }),
      deps,
    );
    const body = (await response.json()) as { error: { code: number } };
    expect(body.error.code).toBe(-32601);
    expect(transport.wakes).toEqual([]);
  });

  it("accepts the initialized notification and rejects a body that is too large", async () => {
    const { deps, tokens } = await setup();
    const initialized = await handleGatewayMcp(
      mcpRequest(tokens.access_token, { jsonrpc: "2.0", method: "notifications/initialized" }),
      deps,
    );
    expect(initialized.status).toBe(202);
    const oversized = await handleGatewayMcp(
      new Request(MCP, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tokens.access_token}`,
        },
        body: "x".repeat(1_048_577),
      }),
      deps,
    );
    expect(oversized.status).toBe(413);
  });
});
