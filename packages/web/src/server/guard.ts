import type { ApiTokenScope } from "@dash/core";
import { resolveAuth, sessionAccount } from "./auth.ts";
import { multiTenancyEnabled } from "./env.ts";
import { organizationRefusal } from "./tenancy/context.ts";
import { ORGANIZATION_NOT_FOUND } from "./tenancy/request.ts";
import { ensureSeeded } from "./seed.ts";
import { bearerToken, error, hasScope, isAdmin, type AuthContext, type WorkspaceAuthContext } from "./http.ts";
import { ensurePersonalWorkspace, getWorkspace, WorkspaceError } from "./services/workspaces.ts";

export async function withSeed<T>(fn: () => Promise<T> | T): Promise<T> {
  await ensureSeeded();
  return fn();
}

/**
 * Require a signed-in browser session, with no organization. The consent page
 * uses this check before the person selects an organization.
 */
export async function requireBrowserSession(request: Request): Promise<Response | undefined> {
  if (multiTenancyEnabled()) {
    if (!bearerToken(request) && (await sessionAccount(request))) return undefined;
    return error(401, "Authentication required", "unauthenticated");
  }
  const auth = await requireUser(request, "read");
  if (isResponse(auth)) return auth;
  return auth.via === "session" ? undefined : error(403, "Sign in to Dash in the browser", "forbidden");
}

export async function requireUser(
  request: Request,
  scope: ApiTokenScope = "read",
): Promise<AuthContext | Response> {
  const refusal = organizationRefusal();
  if (refusal) {
    return error(refusal.status, refusal.message, refusal.code);
  }
  await ensureSeeded();
  const auth = await resolveAuth(request);
  if (!auth) {
    // The person is signed in, but this organization does not have them as a member.
    if (multiTenancyEnabled() && !bearerToken(request) && (await sessionAccount(request))) {
      const { status, message, code } = ORGANIZATION_NOT_FOUND;
      return error(status, message, code);
    }
    return error(401, "Authentication required", "unauthenticated");
  }
  // The MCP spec binds an OAuth access token to the MCP endpoint, its audience.
  if (auth.tokenKind === "oauth" && scope !== "mcp") {
    return error(403, "An OAuth agent token works only at the MCP endpoint", "forbidden");
  }
  if (!hasScope(auth, scope)) {
    return error(403, `Missing scope: ${scope}`, "forbidden");
  }
  return auth;
}

/**
 * Member management mints accounts and changes roles, so it needs an admin's
 * browser session. An API token, even an admin's, cannot invite or promote.
 */
export async function requireAdminSession(request: Request): Promise<AuthContext | Response> {
  const auth = await requireUser(request, "write");
  if (isResponse(auth)) {
    return auth;
  }
  if (auth.via === "token") {
    return error(403, "Session authentication required to manage members", "forbidden");
  }
  if (!isAdmin(auth.user)) {
    return error(403, "Admin role required", "forbidden");
  }
  return auth;
}

/**
 * Account, settings, and credential changes need a browser session.
 * An API token cannot make them, so a leaked token cannot take over the account.
 */
export async function requireSession(
  request: Request,
  scope: ApiTokenScope,
  purpose: string,
): Promise<AuthContext | Response> {
  const auth = await requireUser(request, scope);
  if (isResponse(auth)) {
    return auth;
  }
  if (auth.via === "token") {
    return error(403, `Session authentication required to ${purpose}`, "forbidden");
  }
  return auth;
}

export function isResponse(value: AuthContext | Response): value is Response {
  return value instanceof Response;
}

export async function requireWorkspace(
  request: Request, scope: ApiTokenScope = "read",
): Promise<WorkspaceAuthContext | Response> {
  const auth = await requireUser(request, scope);
  if (isResponse(auth)) return auth;
  const requestedId = request.headers.get("x-dash-workspace-id");
  if (auth.via === "token" && requestedId && requestedId !== auth.workspaceId) {
    return error(403, "This token belongs to a different workspace", "forbidden");
  }
  const id = auth.via === "token" ? auth.workspaceId : requestedId ?? await ensurePersonalWorkspace(auth.user.id);
  if (!id) return error(403, "The token has no workspace", "forbidden");
  try {
    const workspace = await getWorkspace(auth.user, id);
    if (scope === "write" && workspace.role === "viewer") {
      return error(403, "Editor access required", "forbidden");
    }
    return { ...auth, workspace };
  } catch (cause) {
    if (cause instanceof WorkspaceError) return error(cause.status, cause.message, "workspace_access");
    throw cause;
  }
}
