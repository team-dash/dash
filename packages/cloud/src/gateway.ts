import type { CloudInstance } from "./types.ts";
import { mintGatewayCredential, gatewaySecretConfigured } from "./gateway-credential.ts";
import {
  gatewayMcpResource,
  resolveGatewayAccessToken,
  type GatewayGrant,
  type GatewayOAuthStore,
} from "./gateway-oauth.ts";
import {
  GATEWAY_RATE_LIMIT,
  GATEWAY_RATE_WINDOW_MS,
  type GatewayRateLimiter,
} from "./gateway-rate-limit.ts";
import { gatewayToolsForScopes, gatewayToolAllowed, gatewayMcpTool } from "./gateway-tools.ts";
import type { GatewayScope } from "./gateway-scopes.ts";
import { cloudGatewayPathEnabled } from "./switch.ts";

export type GatewayAuditRecord = {
  auditId: string;
  organizationId: string | null;
  accountId: string | null;
  grantId: string | null;
  instanceId: string | null;
  workspaceId: string | null;
  action: string;
  tool: string | null;
  ok: boolean;
  code: string | null;
  createdAt: string;
};

export interface GatewayAuditStore {
  append(record: GatewayAuditRecord): Promise<void>;
}

export type GatewayMembership = {
  accountStillOwner(accountId: string, organizationId: string): Promise<boolean>;
  instanceForOrg(organizationId: string, instanceId: string): Promise<CloudInstance | undefined>;
  workspaceAccess(
    instance: CloudInstance,
    email: string,
    workspaceId: string,
  ): Promise<{ userId: string; role: string } | undefined>;
  accountEmail(accountId: string): Promise<string | undefined>;
};

export type GatewayTransport = {
  wake(instanceId: string): Promise<void>;
  call(instance: CloudInstance, request: Request): Promise<Response>;
};

export type GatewayDeps = {
  instancesSwitch: string | undefined;
  gatewaySwitch: string | undefined;
  secret: string | undefined;
  origin: string;
  store: GatewayOAuthStore;
  membership: GatewayMembership;
  transport: GatewayTransport;
  rateLimiter: GatewayRateLimiter;
  audit: GatewayAuditStore;
  clientKey?: string;
  now?: () => Date;
};

const MAX_MCP_BODY = 1_048_576;
const GATEWAY_IP_RATE_LIMIT = 120;

type JsonRpc = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

function hidden(): Response {
  return Response.json({ ok: false, code: "not_found", message: "Not found." }, { status: 404 });
}

function challenge(origin: string, invalid: boolean): Response {
  const metadata = `${origin}/.well-known/oauth-protected-resource/api/cloud/gateway/mcp/`;
  const value = invalid
    ? `Bearer error="invalid_token", resource_metadata="${metadata}", scope="dashboard:read data:query"`
    : `Bearer resource_metadata="${metadata}", scope="dashboard:read data:query"`;
  return new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "www-authenticate": value,
      "access-control-expose-headers": "www-authenticate",
      "cache-control": "no-store",
    },
  });
}

function insufficientScope(origin: string, scope: string): Response {
  const metadata = `${origin}/.well-known/oauth-protected-resource/api/cloud/gateway/mcp/`;
  return new Response(JSON.stringify({ error: "insufficient_scope" }), {
    status: 403,
    headers: {
      "content-type": "application/json",
      "www-authenticate": `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${metadata}"`,
      "cache-control": "no-store",
    },
  });
}

async function audit(
  deps: GatewayDeps,
  grant: GatewayGrant | undefined,
  action: string,
  ok: boolean,
  extra: { tool?: string | null; code?: string | null } = {},
): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  await deps.audit
    .append({
      auditId: crypto.randomUUID(),
      organizationId: grant?.organizationId ?? null,
      accountId: grant?.accountId ?? null,
      grantId: grant?.grantId ?? null,
      instanceId: grant?.instanceId ?? null,
      workspaceId: grant?.workspaceId ?? null,
      action,
      tool: extra.tool ?? null,
      ok,
      code: extra.code ?? null,
      createdAt: now.toISOString(),
    })
    .catch(() => undefined);
}

function localToolReply(value: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
  };
}

function copySafeHeaders(source: Headers): Headers {
  const headers = new Headers();
  const allow = [
    "content-type",
    "accept",
    "mcp-protocol-version",
    "mcp-session-id",
    "last-event-id",
  ];
  for (const name of allow) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

async function authorizeCall(
  deps: GatewayDeps,
  request: Request,
): Promise<
  | { error: Response; grant?: undefined; email?: undefined; role?: undefined; instance?: undefined }
  | {
      error?: undefined;
      grant: GatewayGrant;
      email: string;
      role: string;
      instance: CloudInstance;
    }
> {
  const token = bearerToken(request);
  if (!token) {
    await audit(deps, undefined, "mcp", false, { code: "unauthorized" });
    return { error: challenge(deps.origin, false) };
  }
  const grant = await resolveGatewayAccessToken(
    deps.store,
    token,
    gatewayMcpResource(deps.origin),
    (deps.now ?? (() => new Date()))(),
  );
  if (!grant) {
    await audit(deps, undefined, "mcp", false, { code: "invalid_token" });
    return { error: challenge(deps.origin, true) };
  }
  const owner = await deps.membership.accountStillOwner(grant.accountId, grant.organizationId);
  if (!owner) {
    await audit(deps, grant, "mcp", false, { code: "forbidden" });
    return { error: challenge(deps.origin, true) };
  }
  const instance = await deps.membership.instanceForOrg(grant.organizationId, grant.instanceId);
  if (!instance || instance.observedStatus !== "active" || instance.hostnameReleasedAt) {
    await audit(deps, grant, "mcp", false, { code: "not_found" });
    return {
      error: Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "The instance is not available." } },
        { status: 404 },
      ),
    };
  }
  const email = await deps.membership.accountEmail(grant.accountId);
  if (!email) {
    await audit(deps, grant, "mcp", false, { code: "forbidden" });
    return { error: challenge(deps.origin, true) };
  }
  const access = await deps.membership.workspaceAccess(instance, email, grant.workspaceId);
  if (!access) {
    await audit(deps, grant, "mcp", false, { code: "forbidden" });
    return {
      error: Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32001, message: "The workspace is not available." } },
        { status: 403 },
      ),
    };
  }
  return { grant, email, role: access.role, instance };
}

async function readLimitedBody(request: Request, maxBytes: number): Promise<string | undefined> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function proxyToInstance(
  deps: GatewayDeps,
  request: Request,
  grant: GatewayGrant,
  email: string,
  instance: CloudInstance,
  bodyText: string,
): Promise<Response> {
  if (!gatewaySecretConfigured(deps.secret)) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32002, message: "The gateway is not configured." } },
      { status: 503 },
    );
  }
  const credential = await mintGatewayCredential({
    secret: deps.secret,
    instanceId: grant.instanceId,
    organizationId: grant.organizationId,
    workspaceId: grant.workspaceId,
    accountId: grant.accountId,
    email,
    scopes: grant.scopes as GatewayScope[],
    now: (deps.now ?? (() => new Date()))().getTime(),
  });
  try {
    await deps.transport.wake(instance.instanceId);
    const headers = copySafeHeaders(request.headers);
    headers.set("authorization", `Bearer ${credential}`);
    headers.set("x-dash-workspace-id", grant.workspaceId);
    const proxied = new Request(`https://${instance.hostname}/mcp`, {
      method: request.method,
      headers,
      body: request.method === "GET" || request.method === "DELETE" ? undefined : bodyText,
      signal: request.signal,
    });
    const response = await deps.transport.call(instance, proxied);
    const safe = new Headers(response.headers);
    safe.delete("set-cookie");
    safe.delete("authorization");
    safe.delete("www-authenticate");
    safe.delete("location");
    if (response.status >= 300 && response.status < 400) {
      return Response.json(
        { jsonrpc: "2.0", id: null, error: { code: -32003, message: "The instance is not available." } },
        { status: 503 },
      );
    }
    return new Response(response.body, { status: response.status, headers: safe });
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32003, message: "The instance is not available." } },
      { status: 503 },
    );
  }
}

/** Handle one gateway MCP HTTP request. */
export async function handleGatewayMcp(request: Request, deps: GatewayDeps): Promise<Response> {
  if (!cloudGatewayPathEnabled(deps.instancesSwitch, deps.gatewaySwitch)) return hidden();
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
        "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
      },
    });
  }

  const ipLimited = await deps.rateLimiter.hit(
    `mcp:${deps.clientKey ?? "local"}`,
    GATEWAY_IP_RATE_LIMIT,
    GATEWAY_RATE_WINDOW_MS,
    (deps.now ?? (() => new Date()))().getTime(),
  );
  if (!ipLimited.ok) {
    await audit(deps, undefined, "mcp", false, { code: "rate_limited" });
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": String(ipLimited.retryAfterSeconds) },
    });
  }

  const auth = await authorizeCall(deps, request);
  if (auth.error) return auth.error;

  const limited = await deps.rateLimiter.hit(
    `grant:${auth.grant.grantId}`,
    GATEWAY_RATE_LIMIT,
    GATEWAY_RATE_WINDOW_MS,
    (deps.now ?? (() => new Date()))().getTime(),
  );
  if (!limited.ok) {
    await audit(deps, auth.grant, "mcp", false, { code: "rate_limited" });
    return new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": String(limited.retryAfterSeconds) },
    });
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_MCP_BODY) {
    return Response.json(rpcError(null, -32600, "The request body is too large."), { status: 413 });
  }
  const bodyText =
    request.method === "GET" || request.method === "DELETE"
      ? ""
      : await readLimitedBody(request, MAX_MCP_BODY);
  if (bodyText === undefined) {
    return Response.json(rpcError(null, -32600, "The request body is too large."), { status: 413 });
  }
  if (request.method !== "POST") {
    const response = await proxyToInstance(deps, request, auth.grant, auth.email, auth.instance, bodyText);
    await audit(deps, auth.grant, "mcp_stream", response.ok);
    return response;
  }

  let message: JsonRpc;
  try {
    message = JSON.parse(bodyText) as JsonRpc;
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error."), { status: 400 });
  }
  if (Array.isArray(message)) {
    return Response.json(rpcError(null, -32600, "Batch requests are not supported."), { status: 400 });
  }

  const method = typeof message.method === "string" ? message.method : "";
  if (method === "initialize") {
    await audit(deps, auth.grant, "initialize", true);
    const params = asRecord(message.params);
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const supported = new Set(["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]);
    const protocolVersion = supported.has(requested) ? requested : "2025-03-26";
    return Response.json(
      rpcResult(message.id, {
        protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "dash-cloud-gateway", version: "0.0.0" },
      }),
    );
  }
  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }
  if (method === "ping") {
    return Response.json(rpcResult(message.id, {}));
  }
  if (method === "tools/list") {
    await audit(deps, auth.grant, "tools_list", true);
    return Response.json(
      rpcResult(message.id, {
        tools: gatewayToolsForScopes(auth.grant.scopes, auth.role).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      }),
    );
  }
  if (method === "tools/call") {
    const params = asRecord(message.params);
    const name = typeof params.name === "string" ? params.name : "";
    const tool = gatewayMcpTool(name);
    if (!tool) {
      await audit(deps, auth.grant, "tools_call", false, { tool: name, code: "not_found" });
      return Response.json(
        rpcResult(message.id, {
          content: [{ type: "text", text: JSON.stringify({ ok: false, code: "not_found", message: "Not found." }) }],
          isError: true,
        }),
      );
    }
    if (!gatewayToolAllowed(name, auth.grant.scopes, auth.role)) {
      await audit(deps, auth.grant, "tools_call", false, { tool: name, code: "insufficient_scope" });
      return insufficientScope(deps.origin, tool.scope === "grant" ? auth.grant.scopes.join(" ") : tool.scope);
    }
    if (name === "get_connected_profile") {
      await audit(deps, auth.grant, "tools_call", true, { tool: name });
      return Response.json(
        rpcResult(
          message.id,
          localToolReply({
            ok: true,
            profileId: auth.grant.grantId,
            organizationId: auth.grant.organizationId,
            instanceId: auth.grant.instanceId,
            workspaceId: auth.grant.workspaceId,
            scopes: auth.grant.scopes,
          }),
        ),
      );
    }
    if (name === "get_instance_status") {
      await audit(deps, auth.grant, "tools_call", true, { tool: name });
      return Response.json(
        rpcResult(
          message.id,
          localToolReply({
            ok: true,
            instanceId: auth.instance.instanceId,
            displayName: auth.instance.displayName,
            hostname: auth.instance.hostname,
            status: auth.instance.observedStatus,
            lastActiveAt: auth.instance.lastActiveAt,
          }),
        ),
      );
    }
    const response = await proxyToInstance(deps, request, auth.grant, auth.email, auth.instance, bodyText);
    await audit(deps, auth.grant, "tools_call", response.ok, { tool: name });
    return response;
  }
  if (method.startsWith("resources/")) {
    if (!auth.grant.scopes.includes("dashboard:read")) {
      await audit(deps, auth.grant, method, false, { code: "insufficient_scope" });
      return insufficientScope(deps.origin, "dashboard:read");
    }
    const response = await proxyToInstance(deps, request, auth.grant, auth.email, auth.instance, bodyText);
    await audit(deps, auth.grant, method, response.ok);
    return response;
  }
  if (method.startsWith("prompts/")) {
    if (!auth.grant.scopes.includes("data:query")) {
      await audit(deps, auth.grant, method, false, { code: "insufficient_scope" });
      return insufficientScope(deps.origin, "data:query");
    }
    const response = await proxyToInstance(deps, request, auth.grant, auth.email, auth.instance, bodyText);
    await audit(deps, auth.grant, method, response.ok);
    return response;
  }
  if (method.startsWith("notifications/")) {
    const response = await proxyToInstance(deps, request, auth.grant, auth.email, auth.instance, bodyText);
    await audit(deps, auth.grant, method, response.ok);
    return response;
  }

  await audit(deps, auth.grant, method || "mcp", false, { code: "method_not_found" });
  return Response.json(rpcError(message.id, -32601, "Method not found."), { status: 200 });
}

export function gatewayFlagsOn(deps: Pick<GatewayDeps, "instancesSwitch" | "gatewaySwitch">): boolean {
  return cloudGatewayPathEnabled(deps.instancesSwitch, deps.gatewaySwitch);
}
