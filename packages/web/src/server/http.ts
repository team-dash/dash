import type { ApiTokenKind, ApiTokenScope, PublicUser, UserRole, Workspace } from "@dash/core";
import { multiTenancyEnabled } from "./env.ts";

export const SESSION_COOKIE = "dash_session";

/**
 * The name of the session cookie. In production with many organizations, a
 * browser accepts the `__Host-` cookie only from this exact address. A
 * different site below the same domain then cannot set it.
 */
function sessionCookieName(): string {
  const hostOnly = multiTenancyEnabled() && process.env.NODE_ENV === "production";
  return hostOnly ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}

export function sessionTokenOf(request: Request): string | undefined {
  return parseCookies(request.headers.get("cookie"))[sessionCookieName()] || undefined;
}
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;

export interface AuthContext {
  user: PublicUser;
  scopes: ApiTokenScope[];
  via: "session" | "token";
  /** Set when `via` is `token`. An `oauth` token works only at the MCP endpoint. */
  tokenKind?: ApiTokenKind;
  tokenId?: string;
  workspaceId?: string;
  /** Agent role. A missing value on a token reads as Data Analyst. */
  refreshRole?: "data_analyst" | "data_management";
}

export interface WorkspaceAuthContext extends AuthContext {
  workspace: Workspace;
}

function privateResponse(response: Response): Response {
  response.headers.set("cache-control", "no-store");
  const vary = response.headers.get("vary");
  if (!vary) {
    response.headers.set("vary", "Cookie");
    return response;
  }
  const listed = vary.split(",").some((part) => part.trim().toLowerCase() === "cookie");
  if (!listed) {
    response.headers.set("vary", `${vary}, Cookie`);
  }
  return response;
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  return privateResponse(Response.json(data, init));
}

export function error(
  status: number,
  message: string,
  code = "error",
): Response {
  return privateResponse(Response.json({ error: { message, code } }, { status }));
}

export function parseCookies(header: string | null): Record<string, string> {
  if (!header) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) {
      continue;
    }
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      // A different site below the same domain can set a cookie that is not valid. Ignore it.
    }
  }
  return out;
}

export function sessionCookie(token: string, isProduction: boolean): string {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const parts = [
    `${sessionCookieName()}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (isProduction) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function clearSessionCookie(isProduction: boolean): string {
  const parts = [
    `${sessionCookieName()}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isProduction) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  if (!header) {
    return undefined;
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
}

export async function readJson<T>(request: Request): Promise<T> {
  return (await request.json()) as T;
}

export function hasScope(auth: AuthContext, scope: ApiTokenScope): boolean {
  return auth.scopes.includes(scope);
}

export function isAdmin(user: { role: UserRole }): boolean {
  return user.role === "admin";
}
