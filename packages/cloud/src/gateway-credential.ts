import { instanceScopesForGateway, isGatewayScope, type GatewayScope } from "./gateway-scopes.ts";
import {
  gatewayBase64UrlDecode,
  gatewayBase64UrlEncode,
  gatewayHashesEqual,
  gatewayHmac,
  gatewayRandomToken,
} from "./gateway-crypto.ts";

export const GATEWAY_CREDENTIAL_PREFIX = "dash_gw_";
export const GATEWAY_CREDENTIAL_TTL_MS = 60_000;
export const GATEWAY_ACCESS_TOKEN_PREFIX = "dash_cloud_at_";
export const GATEWAY_REFRESH_TOKEN_PREFIX = "dash_cloud_rt_";

export type GatewayCredentialClaims = {
  v: 1;
  iss: "dash-cloud-gateway";
  aud: string;
  org: string;
  wks: string;
  sub: string;
  email: string;
  scopes: GatewayScope[];
  exp: number;
  jti: string;
};

export function gatewaySecretConfigured(secret: string | undefined): secret is string {
  return Boolean(secret && secret.trim().length >= 32);
}

/** Issue a short-lived credential for one instance call. */
export async function mintGatewayCredential(input: {
  secret: string;
  instanceId: string;
  organizationId: string;
  workspaceId: string;
  accountId: string;
  email: string;
  scopes: GatewayScope[];
  now?: number;
  ttlMs?: number;
}): Promise<string> {
  const now = input.now ?? Date.now();
  const claims: GatewayCredentialClaims = {
    v: 1,
    iss: "dash-cloud-gateway",
    aud: input.instanceId,
    org: input.organizationId,
    wks: input.workspaceId,
    sub: input.accountId,
    email: input.email,
    scopes: [...input.scopes],
    exp: now + (input.ttlMs ?? GATEWAY_CREDENTIAL_TTL_MS),
    jti: gatewayRandomToken(16),
  };
  const payload = gatewayBase64UrlEncode(JSON.stringify(claims));
  const signature = await gatewayHmac(input.secret, payload);
  return `${GATEWAY_CREDENTIAL_PREFIX}${payload}.${signature}`;
}

export function isGatewayCredential(token: string): boolean {
  return token.startsWith(GATEWAY_CREDENTIAL_PREFIX);
}

export function isGatewayAccessToken(token: string): boolean {
  return token.startsWith(GATEWAY_ACCESS_TOKEN_PREFIX);
}

/** Verify a gateway credential. A bad token returns undefined. */
export async function verifyGatewayCredential(input: {
  token: string;
  secret: string;
  instanceId: string;
  now?: number;
}): Promise<GatewayCredentialClaims | undefined> {
  if (!isGatewayCredential(input.token) || !gatewaySecretConfigured(input.secret)) return undefined;
  const raw = input.token.slice(GATEWAY_CREDENTIAL_PREFIX.length);
  const split = raw.lastIndexOf(".");
  if (split <= 0) return undefined;
  const payload = raw.slice(0, split);
  const signature = raw.slice(split + 1);
  const expected = await gatewayHmac(input.secret, payload);
  if (!gatewayHashesEqual(signature, expected)) return undefined;
  const decoded = gatewayBase64UrlDecode(payload);
  if (!decoded) return undefined;
  let claims: GatewayCredentialClaims;
  try {
    claims = JSON.parse(decoded) as GatewayCredentialClaims;
  } catch {
    return undefined;
  }
  if (claims.v !== 1 || claims.iss !== "dash-cloud-gateway") return undefined;
  if (claims.aud !== input.instanceId) return undefined;
  if (!claims.org || !claims.wks || !claims.sub || !claims.email) return undefined;
  if (!Array.isArray(claims.scopes) || claims.scopes.length === 0) return undefined;
  if (claims.scopes.some((scope) => !isGatewayScope(scope))) return undefined;
  const now = input.now ?? Date.now();
  if (typeof claims.exp !== "number" || claims.exp <= now) return undefined;
  return claims;
}

export function credentialInstanceScopes(claims: GatewayCredentialClaims): Array<"read" | "write" | "mcp"> {
  return instanceScopesForGateway(claims.scopes);
}
