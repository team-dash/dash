import { isIP } from "node:net";
import { multiTenancyEnabled, trustsProxy } from "../env.ts";
import { isCsrfRequestAllowed } from "@tanstack/react-start";
import { bearerToken, sessionTokenOf } from "../http.ts";
import { tenancyReady } from "./adoption.ts";
import { runInOrganization, runWithRefusal, type OrganizationRef, type OrganizationRefusal } from "./context.ts";
import { organizationOfToken } from "./credentials.ts";
import { findActiveOrganization } from "./registry.ts";
import { routeClass } from "./routes.ts";

export const ORGANIZATION_HEADER = "x-dash-organization-id";

/** An unknown organization, a suspended one, and one without this person all get the same answer. */
export const ORGANIZATION_NOT_FOUND: OrganizationRefusal = {
  status: 404,
  message: "Organization not found",
  code: "organization_not_found",
};

const UNAUTHENTICATED: OrganizationRefusal = {
  status: 401,
  message: "Authentication required",
  code: "unauthenticated",
};

const ORGANIZATION_REQUIRED: OrganizationRefusal = {
  status: 400,
  message: "Select an organization",
  code: "organization_required",
};

type Resolved = { organization: OrganizationRef } | { refusal: OrganizationRefusal };

/**
 * Find the organization that a request names. The result is not an access
 * decision: the guard then checks the credential in that organization.
 */
async function resolveOrganization(request: Request, path: string): Promise<Resolved> {
  const token = bearerToken(request);
  const named = request.headers.get(ORGANIZATION_HEADER)?.trim();
  if (token) {
    const organization = await organizationOfToken(token);
    if (!organization) return { refusal: UNAUTHENTICATED };
    if (named && named !== organization.id) {
      return {
        refusal: { status: 403, message: "This token belongs to a different organization", code: "forbidden" },
      };
    }
    return { organization };
  }
  // An MCP client sends a token. A browser session at this address would act in no known organization.
  if (path === "/mcp") return { refusal: UNAUTHENTICATED };
  if (!sessionTokenOf(request)) return { refusal: UNAUTHENTICATED };
  const organization = named ? await findActiveOrganization(named) : undefined;
  if (organization) return { organization };
  // A visitor with no valid session does not learn if the organization exists.
  const { sessionAccount } = await import("../auth.ts");
  if (!(await sessionAccount(request))) return { refusal: UNAUTHENTICATED };
  return { refusal: named ? ORGANIZATION_NOT_FOUND : ORGANIZATION_REQUIRED };
}

function hostOf(request: Request): URL | undefined {
  const forwarded = trustsProxy() ? request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() : undefined;
  const host = forwarded || request.headers.get("host") || new URL(request.url).host;
  return URL.canParse(`http://${host}`) ? new URL(`http://${host}`) : undefined;
}

/** Loopback, a private network address, or a name with no public domain. */
function isLocalHost(hostname: string): boolean {
  const name = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(name) === 4) return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(name);
  if (isIP(name) === 6) return name === "::1" || /^f[cd]/.test(name) || name.startsWith("fe80");
  return !name.includes(".") || name.endsWith(".local") || name.endsWith(".localhost");
}

/** Accept only the configured address. Local development also accepts local addresses. */
export function acceptsHost(request: Request): boolean {
  const host = hostOf(request);
  if (!host) return false;
  const configured = process.env.DASH_PUBLIC_URL?.trim();
  if (configured && URL.canParse(configured) && new URL(configured).host === host.host) return true;
  return process.env.NODE_ENV !== "production" && isLocalHost(host.hostname);
}

/**
 * The router ignores the case of a path and decodes it. The checks here and an
 * access rule of a proxy do not. Refuse a path that means a different route to
 * the router.
 */
function hidesRoute(path: string, method: string): boolean {
  let plain = path;
  try {
    for (let next = decodeURIComponent(plain); next !== plain; next = decodeURIComponent(plain)) plain = next;
  } catch {
    return true;
  }
  plain = plain.toLowerCase().replace(/[/\\]+/g, "/");
  const operator = (value: string) => /^\/operator(?:\/|$)/.test(value);
  return routeClass(plain, method) !== routeClass(path, method) || operator(plain) !== operator(path);
}

/** Requests that read data. A browser can send these from a different site with no harm. */
const READ_METHODS = ["GET", "HEAD", "OPTIONS"];

/**
 * True when a write comes from a page of Dash, or uses no browser session. A
 * browser adds the session cookie by itself, also for a form on a different
 * site. A token does not have this risk, because a page must know it.
 */
async function acceptsOrigin(request: Request, path: string): Promise<boolean> {
  if (READ_METHODS.includes(request.method)) return true;
  const operator = path.startsWith("/operator/");
  if (!operator && (!path.startsWith("/api/") || bearerToken(request))) return true;
  const configured = process.env.DASH_PUBLIC_URL?.trim();
  const context = { request } as Parameters<typeof isCsrfRequestAllowed>[1];
  return isCsrfRequestAllowed(
    {
      // Behind a proxy, the server sees a different address than the browser.
      origin: (origin) =>
        (configured !== undefined && URL.canParse(configured) && new URL(configured).origin === origin) ||
        (process.env.NODE_ENV !== "production" && URL.canParse(origin) && new URL(origin).host === hostOf(request)?.host),
      // A browser always names the origin of a write. A script with no cookie does not need one.
      allowRequestsWithoutOriginCheck: !operator && sessionTokenOf(request) === undefined,
    },
    context,
  );
}

/**
 * Run a request in the context of its organization. In single-organization
 * mode this function only calls `next`.
 */
export async function withRequestTenant<T>(request: Request, next: () => T | Promise<T>): Promise<T | Response> {
  if (!multiTenancyEnabled()) return next();
  const path = new URL(request.url).pathname;
  const area = routeClass(path, request.method);
  if (area !== "system" && !acceptsHost(request)) {
    return Response.json(
      { error: { message: "Dash does not serve this address", code: "wrong_host" } },
      { status: 421, headers: { "cache-control": "no-store" } },
    );
  }
  if (hidesRoute(path, request.method)) {
    return Response.json(
      { error: { message: "Not found", code: "not_found" } },
      { status: 404, headers: { "cache-control": "no-store" } },
    );
  }
  if (!(await acceptsOrigin(request, path))) {
    return Response.json(
      { error: { message: "Dash accepts this request only from its own pages", code: "wrong_origin" } },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }
  if (area === undefined || area === "system" || area === "public") return next();
  await tenancyReady();
  if (area !== "organization") return next();
  const resolved = await resolveOrganization(request, path.replace(/\/+$/, ""));
  return "organization" in resolved
    ? runInOrganization(resolved.organization, () => next())
    : runWithRefusal(resolved.refusal, () => next());
}
