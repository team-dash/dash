import { GATEWAY_SCOPES, parseGatewayScopes, type GatewayScope } from "./gateway-scopes.ts";
import {
  gatewayHash,
  gatewayHashesEqual,
  gatewayPkceChallenge,
  gatewayRandomToken,
} from "./gateway-crypto.ts";
import {
  GATEWAY_ACCESS_TOKEN_PREFIX,
  GATEWAY_REFRESH_TOKEN_PREFIX,
} from "./gateway-credential.ts";

export const GATEWAY_ACCESS_TTL_SECONDS = 60 * 60;
export const GATEWAY_GRANT_TTL_MS = 90 * 86_400_000;
export const GATEWAY_CODE_TTL_MS = 5 * 60_000;
export const GATEWAY_MCP_PATH = "/api/cloud/gateway/mcp/";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const BLOCKED_SCHEMES = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "ftp:",
  "javascript:",
  "vbscript:",
  "ws:",
  "wss:",
]);
const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const MAX_TOKEN_BODY = 16_384;

export type GatewayOAuthClient = {
  clientId: string;
  name: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  secretHash: string | null;
  createdAt: string;
};

export type GatewayOAuthCode = {
  codeId: string;
  codeHash: string;
  clientId: string;
  grantId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

export type GatewayGrant = {
  grantId: string;
  accountId: string;
  organizationId: string;
  instanceId: string;
  workspaceId: string;
  clientId: string;
  clientName: string;
  scopes: GatewayScope[];
  resource: string;
  accessTokenHash: string | null;
  refreshTokenHash: string | null;
  previousRefreshTokenHash: string | null;
  accessExpiresAt: string | null;
  grantExpiresAt: string;
  revokedAt: string | null;
  createdAt: string;
};

export type GatewayOAuthStore = {
  insertClient(client: GatewayOAuthClient): Promise<void>;
  getClient(clientId: string): Promise<GatewayOAuthClient | undefined>;
  insertCode(code: GatewayOAuthCode): Promise<void>;
  getCodeByHash(codeHash: string): Promise<GatewayOAuthCode | undefined>;
  claimCode(codeId: string, usedAt: string): Promise<boolean>;
  insertGrant(grant: GatewayGrant): Promise<void>;
  getGrant(grantId: string): Promise<GatewayGrant | undefined>;
  findGrantByAccessHash(accessTokenHash: string): Promise<GatewayGrant | undefined>;
  findGrantByRefreshHash(refreshTokenHash: string): Promise<GatewayGrant | undefined>;
  findGrantByPreviousRefreshHash(refreshTokenHash: string): Promise<GatewayGrant | undefined>;
  rotateGrantTokens(input: {
    grantId: string;
    expectedRefreshHash: string | null;
    accessTokenHash: string;
    refreshTokenHash: string;
    previousRefreshTokenHash: string | null;
    accessExpiresAt: string;
    grantExpiresAt: string;
  }): Promise<boolean>;
  revokeGrant(grantId: string, revokedAt: string): Promise<void>;
};

export type OAuthResult = {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
};

export const GATEWAY_OAUTH_CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-max-age": "86400",
};

function oauthError(status: number, error: string, description: string): OAuthResult {
  return { status, body: { error, error_description: description } };
}

export function gatewayOauthResponse(result: OAuthResult): Response {
  return Response.json(result.body, {
    status: result.status,
    headers: {
      ...GATEWAY_OAUTH_CORS,
      "cache-control": "no-store",
      pragma: "no-cache",
      ...result.headers,
    },
  });
}

export function gatewayOauthPreflight(): Response {
  return new Response(null, { status: 204, headers: GATEWAY_OAUTH_CORS });
}

export function gatewayMcpResource(origin: string): string {
  return `${origin}${GATEWAY_MCP_PATH}`;
}

export function gatewayProtectedResourceMetadata(origin: string) {
  return {
    resource: gatewayMcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [...GATEWAY_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Dash Cloud gateway",
  };
}

export function gatewayAuthorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/cloud/oauth/authorize/`,
    token_endpoint: `${origin}/api/cloud/gateway/oauth/token/`,
    registration_endpoint: `${origin}/api/cloud/gateway/oauth/register/`,
    revocation_endpoint: `${origin}/api/cloud/gateway/oauth/revoke/`,
    scopes_supported: [...GATEWAY_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    code_challenge_methods_supported: ["S256"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  };
}

export function parseGatewayRedirectUri(value: string): URL | undefined {
  if (value.includes("#") || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.username || url.password) return undefined;
  if (url.protocol === "https:") return url.host ? url : undefined;
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname) ? url : undefined;
  return BLOCKED_SCHEMES.has(url.protocol) ? undefined : url;
}

function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const left = parseGatewayRedirectUri(registered);
  const right = parseGatewayRedirectUri(requested);
  if (!left || !right || left.protocol !== "http:" || right.protocol !== "http:") return false;
  return (
    left.hostname === right.hostname && left.pathname === right.pathname && left.search === right.search
  );
}

function isGatewayResource(value: string, origin: string): boolean {
  const normalized = value.replace(/\/+$/, "");
  const resource = gatewayMcpResource(origin).replace(/\/+$/, "");
  return normalized === resource || normalized === origin;
}

export async function registerGatewayClient(
  store: GatewayOAuthStore,
  input: unknown,
): Promise<OAuthResult> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return oauthError(400, "invalid_client_metadata", "The client metadata is not valid.");
  }
  const data = input as Record<string, unknown>;
  const redirectUris = Array.isArray(data.redirect_uris)
    ? data.redirect_uris.filter((item): item is string => typeof item === "string")
    : [];
  if (redirectUris.length < 1 || redirectUris.length > 10) {
    return oauthError(400, "invalid_client_metadata", "The client metadata is not valid.");
  }
  if (redirectUris.some((uri) => uri.length > 2_000 || !parseGatewayRedirectUri(uri))) {
    return oauthError(
      400,
      "invalid_redirect_uri",
      "Each redirect URI must use https, http on a loopback host, or an app scheme, with no fragment.",
    );
  }
  if (Array.isArray(data.response_types) && data.response_types.some((type) => type !== "code")) {
    return oauthError(400, "invalid_client_metadata", "Only the code response type is supported.");
  }
  if (
    Array.isArray(data.grant_types) &&
    !data.grant_types.every((grant) => grant === "authorization_code" || grant === "refresh_token")
  ) {
    return oauthError(
      400,
      "invalid_client_metadata",
      "Only the authorization_code and refresh_token grants are supported.",
    );
  }
  const method =
    data.token_endpoint_auth_method === "none" ||
    data.token_endpoint_auth_method === "client_secret_post" ||
    data.token_endpoint_auth_method === "client_secret_basic"
      ? data.token_endpoint_auth_method
      : data.token_endpoint_auth_method === undefined
        ? "client_secret_basic"
        : undefined;
  if (!method) {
    return oauthError(400, "invalid_client_metadata", "The client metadata is not valid.");
  }
  const secret = method === "none" ? null : gatewayRandomToken(32);
  const client: GatewayOAuthClient = {
    clientId: gatewayRandomToken(16),
    name:
      typeof data.client_name === "string" && data.client_name.trim()
        ? data.client_name.trim().slice(0, 100)
        : "MCP client",
    redirectUris,
    tokenEndpointAuthMethod: method,
    secretHash: secret ? await gatewayHash(secret) : null,
    createdAt: new Date().toISOString(),
  };
  await store.insertClient(client);
  return {
    status: 201,
    body: {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(Date.parse(client.createdAt) / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    },
  };
}

export type GatewayAuthorizationRequest = {
  client: GatewayOAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
  requestedScopes: GatewayScope[];
};

export type GatewayAuthorizationCheck =
  | { ok: true; request: GatewayAuthorizationRequest }
  | { ok: false; message: string; redirectTo?: string };

function withParams(target: string, params: Record<string, string | null>): string {
  const url = new URL(target);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return url.href;
}

export async function checkGatewayAuthorizationRequest(
  store: GatewayOAuthStore,
  query: URLSearchParams,
  origin: string,
): Promise<GatewayAuthorizationCheck> {
  const clientId = query.get("client_id") ?? "";
  const client = clientId ? await store.getClient(clientId) : undefined;
  if (!client) {
    return { ok: false, message: "Dash Cloud does not know this agent. Connect the agent again." };
  }
  const redirectUri = query.get("redirect_uri") ?? "";
  if (!redirectUri || !client.redirectUris.some((uri) => redirectMatches(uri, redirectUri))) {
    return { ok: false, message: "The agent sent a redirect address that it did not register." };
  }
  const state = query.get("state");
  const fail = (error: string, message: string): GatewayAuthorizationCheck => ({
    ok: false,
    message,
    redirectTo: withParams(redirectUri, { error, error_description: message, state }),
  });
  if (!state) {
    return fail("invalid_request", "The state value is required.");
  }
  if (query.get("response_type") !== "code") {
    return fail("unsupported_response_type", "The response_type must be code.");
  }
  const codeChallenge = query.get("code_challenge") ?? "";
  if (!CODE_CHALLENGE.test(codeChallenge) || query.get("code_challenge_method") !== "S256") {
    return fail("invalid_request", "The request must use PKCE with the S256 method.");
  }
  const resource = query.get("resource");
  if (!resource || !isGatewayResource(resource, origin)) {
    return fail("invalid_target", "The resource must be the Dash Cloud gateway MCP URL.");
  }
  const requestedScopes = parseGatewayScopes(query.get("scope"));
  return {
    ok: true,
    request: {
      client,
      redirectUri,
      codeChallenge,
      state,
      resource: gatewayMcpResource(origin),
      requestedScopes: requestedScopes.length > 0 ? requestedScopes : ["dashboard:read", "data:query"],
    },
  };
}

export async function approveGatewayAuthorization(input: {
  store: GatewayOAuthStore;
  request: GatewayAuthorizationRequest;
  accountId: string;
  organizationId: string;
  instanceId: string;
  workspaceId: string;
  scopes: GatewayScope[];
  now?: Date;
}): Promise<string> {
  const now = input.now ?? new Date();
  const grantId = gatewayRandomToken(16);
  const grant: GatewayGrant = {
    grantId,
    accountId: input.accountId,
    organizationId: input.organizationId,
    instanceId: input.instanceId,
    workspaceId: input.workspaceId,
    clientId: input.request.client.clientId,
    clientName: input.request.client.name,
    scopes: input.scopes,
    resource: input.request.resource,
    accessTokenHash: null,
    refreshTokenHash: null,
    previousRefreshTokenHash: null,
    accessExpiresAt: null,
    grantExpiresAt: new Date(now.getTime() + GATEWAY_GRANT_TTL_MS).toISOString(),
    revokedAt: null,
    createdAt: now.toISOString(),
  };
  await input.store.insertGrant(grant);
  const code = gatewayRandomToken(32);
  await input.store.insertCode({
    codeId: gatewayRandomToken(16),
    codeHash: await gatewayHash(code),
    clientId: input.request.client.clientId,
    grantId,
    redirectUri: input.request.redirectUri,
    codeChallenge: input.request.codeChallenge,
    resource: input.request.resource,
    expiresAt: new Date(now.getTime() + GATEWAY_CODE_TTL_MS).toISOString(),
    usedAt: null,
    createdAt: now.toISOString(),
  });
  return withParams(input.request.redirectUri, {
    code,
    state: input.request.state,
    iss: new URL(input.request.resource).origin,
  });
}

export function denyGatewayAuthorization(request: GatewayAuthorizationRequest): string {
  return withParams(request.redirectUri, {
    error: "access_denied",
    error_description: "The user did not authorize the agent.",
    state: request.state,
    iss: new URL(request.resource).origin,
  });
}

async function readTokenParams(request: Request): Promise<URLSearchParams | undefined> {
  const text = await request.text();
  if (text.length > MAX_TOKEN_BODY) return undefined;
  const type = request.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) return new URLSearchParams(text);
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const params = new URLSearchParams();
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === "string") params.set(key, item);
    }
    return params;
  } catch {
    return undefined;
  }
}

function decodeCredential(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function basicCredentials(request: Request): { id: string; secret: string } | undefined {
  const match = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  if (!match?.[1]) return undefined;
  const decoded = atob(match[1]);
  const index = decoded.indexOf(":");
  if (index === -1) return undefined;
  return {
    id: decodeCredential(decoded.slice(0, index)),
    secret: decodeCredential(decoded.slice(index + 1)),
  };
}

async function authenticateGatewayClient(
  store: GatewayOAuthStore,
  request: Request,
  params: URLSearchParams,
): Promise<GatewayOAuthClient | OAuthResult> {
  const basic = basicCredentials(request);
  const bodyId = params.get("client_id");
  if (basic && bodyId && bodyId !== basic.id) {
    return oauthError(400, "invalid_request", "The client_id values do not match.");
  }
  const clientId = basic?.id ?? bodyId;
  const client = clientId ? await store.getClient(clientId) : undefined;
  const rejected: OAuthResult = {
    ...oauthError(401, "invalid_client", "Client authentication failed."),
    ...(basic ? { headers: { "www-authenticate": 'Basic realm="dash-cloud"' } } : {}),
  };
  if (!client) return rejected;
  if (client.secretHash) {
    const secret = basic?.secret ?? params.get("client_secret") ?? "";
    if (!secret || !gatewayHashesEqual(await gatewayHash(secret), client.secretHash)) {
      return rejected;
    }
  }
  return client;
}

async function issueGrantTokens(
  store: GatewayOAuthStore,
  grant: GatewayGrant,
  expectedRefreshHash: string | null,
  now: Date,
): Promise<OAuthResult | undefined> {
  const accessToken = `${GATEWAY_ACCESS_TOKEN_PREFIX}${gatewayRandomToken(32)}`;
  const refreshToken = `${GATEWAY_REFRESH_TOKEN_PREFIX}${gatewayRandomToken(32)}`;
  const rotated = await store.rotateGrantTokens({
    grantId: grant.grantId,
    expectedRefreshHash,
    accessTokenHash: await gatewayHash(accessToken),
    refreshTokenHash: await gatewayHash(refreshToken),
    previousRefreshTokenHash: grant.refreshTokenHash,
    accessExpiresAt: new Date(now.getTime() + GATEWAY_ACCESS_TTL_SECONDS * 1000).toISOString(),
    grantExpiresAt: new Date(now.getTime() + GATEWAY_GRANT_TTL_MS).toISOString(),
  });
  if (!rotated) return undefined;
  return {
    status: 200,
    body: {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: GATEWAY_ACCESS_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: grant.scopes.join(" "),
    },
  };
}

async function grantStillAllowed(
  store: GatewayOAuthStore,
  grant: GatewayGrant,
  now: Date,
  recheck?: (grant: GatewayGrant) => Promise<boolean>,
): Promise<boolean> {
  if (!recheck) return true;
  if (await recheck(grant)) return true;
  await store.revokeGrant(grant.grantId, now.toISOString());
  return false;
}

async function exchangeGatewayCode(
  store: GatewayOAuthStore,
  params: URLSearchParams,
  client: GatewayOAuthClient,
  origin: string,
  now: Date,
  recheck?: (grant: GatewayGrant) => Promise<boolean>,
): Promise<OAuthResult> {
  const code = params.get("code");
  const verifier = params.get("code_verifier");
  if (!code || !verifier) {
    return oauthError(400, "invalid_request", "The code and code_verifier are required.");
  }
  const invalid = oauthError(
    400,
    "invalid_grant",
    "The authorization code is not valid, has expired, or was already used.",
  );
  const row = await store.getCodeByHash(await gatewayHash(code));
  const redirectUri = params.get("redirect_uri");
  const challenge = await gatewayPkceChallenge(verifier);
  if (
    !row ||
    Date.parse(row.expiresAt) <= now.getTime() ||
    row.clientId !== client.clientId ||
    !redirectUri ||
    redirectUri !== row.redirectUri ||
    !CODE_VERIFIER.test(verifier) ||
    !gatewayHashesEqual(challenge, row.codeChallenge)
  ) {
    return invalid;
  }
  const resource = params.get("resource");
  if (!resource || !isGatewayResource(resource, origin)) {
    return oauthError(400, "invalid_target", "The resource must be the Dash Cloud gateway MCP URL.");
  }
  if (row.resource.replace(/\/+$/, "") !== gatewayMcpResource(origin).replace(/\/+$/, "")) {
    return invalid;
  }
  const claimed = await store.claimCode(row.codeId, now.toISOString());
  if (!claimed) {
    await store.revokeGrant(row.grantId, now.toISOString());
    return invalid;
  }
  const grant = await store.getGrant(row.grantId);
  if (!grant || grant.revokedAt || grant.clientId !== client.clientId) return invalid;
  if (!(await grantStillAllowed(store, grant, now, recheck))) return invalid;
  return (await issueGrantTokens(store, grant, null, now)) ?? invalid;
}

async function refreshGatewayTokens(
  store: GatewayOAuthStore,
  params: URLSearchParams,
  client: GatewayOAuthClient,
  origin: string,
  now: Date,
  recheck?: (grant: GatewayGrant) => Promise<boolean>,
): Promise<OAuthResult> {
  const token = params.get("refresh_token");
  if (!token) {
    return oauthError(400, "invalid_request", "The refresh_token is required.");
  }
  const hash = await gatewayHash(token);
  const reused = await store.findGrantByPreviousRefreshHash(hash);
  if (reused && reused.clientId === client.clientId) {
    await store.revokeGrant(reused.grantId, now.toISOString());
    return oauthError(400, "invalid_grant", "The refresh token is not valid, has expired, or was revoked.");
  }
  const grant = await store.findGrantByRefreshHash(hash);
  if (
    !grant ||
    grant.clientId !== client.clientId ||
    grant.revokedAt ||
    Date.parse(grant.grantExpiresAt) <= now.getTime() ||
    grant.resource.replace(/\/+$/, "") !== gatewayMcpResource(origin).replace(/\/+$/, "")
  ) {
    return oauthError(400, "invalid_grant", "The refresh token is not valid, has expired, or was revoked.");
  }
  if (!(await grantStillAllowed(store, grant, now, recheck))) {
    return oauthError(400, "invalid_grant", "The refresh token is not valid, has expired, or was revoked.");
  }
  return (
    (await issueGrantTokens(store, grant, hash, now)) ??
    oauthError(400, "invalid_grant", "The refresh token is not valid, has expired, or was revoked.")
  );
}

export async function gatewayTokenRequest(
  store: GatewayOAuthStore,
  request: Request,
  origin: string,
  now = new Date(),
  recheck?: (grant: GatewayGrant) => Promise<boolean>,
): Promise<OAuthResult> {
  const params = await readTokenParams(request);
  if (!params) return oauthError(400, "invalid_request", "The request body is not valid.");
  const resource = params.get("resource");
  if (!resource || !isGatewayResource(resource, origin)) {
    return oauthError(400, "invalid_target", "The resource must be the Dash Cloud gateway MCP URL.");
  }
  const grant = params.get("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") {
    return oauthError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
  const client = await authenticateGatewayClient(store, request, params);
  if ("status" in client) return client;
  return grant === "authorization_code"
    ? exchangeGatewayCode(store, params, client, origin, now, recheck)
    : refreshGatewayTokens(store, params, client, origin, now, recheck);
}

export async function gatewayRevokeRequest(
  store: GatewayOAuthStore,
  request: Request,
  now = new Date(),
): Promise<OAuthResult> {
  const params = await readTokenParams(request);
  if (!params) return oauthError(400, "invalid_request", "The request body is not valid.");
  const client = await authenticateGatewayClient(store, request, params);
  if ("status" in client) return client;
  const token = params.get("token");
  if (!token) return oauthError(400, "invalid_request", "The token is required.");
  const hash = await gatewayHash(token);
  const grant =
    (await store.findGrantByAccessHash(hash)) ??
    (await store.findGrantByRefreshHash(hash)) ??
    (await store.findGrantByPreviousRefreshHash(hash));
  if (grant && grant.clientId === client.clientId && !grant.revokedAt) {
    await store.revokeGrant(grant.grantId, now.toISOString());
  }
  return { status: 200, body: {} };
}

export async function resolveGatewayAccessToken(
  store: GatewayOAuthStore,
  token: string,
  resource: string,
  now = new Date(),
): Promise<GatewayGrant | undefined> {
  if (!token.startsWith(GATEWAY_ACCESS_TOKEN_PREFIX)) return undefined;
  const grant = await store.findGrantByAccessHash(await gatewayHash(token));
  if (!grant || grant.revokedAt) return undefined;
  if (!grant.accessExpiresAt || Date.parse(grant.accessExpiresAt) <= now.getTime()) return undefined;
  if (Date.parse(grant.grantExpiresAt) <= now.getTime()) return undefined;
  if (grant.resource.replace(/\/+$/, "") !== resource.replace(/\/+$/, "")) return undefined;
  return grant;
}
