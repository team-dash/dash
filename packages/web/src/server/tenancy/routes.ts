/**
 * The class of a server route.
 *
 * - `organization`: the request must name an organization. The handler gets its context.
 * - `account`: the handler works for a person, a client, or a scheduler, with no organization.
 * - `system`: the system area. It needs a System Admin, and no organization.
 * - `health`: a health check. It skips the host check.
 * - `public`: the handler opens no database.
 */
export type RouteClass = "organization" | "account" | "system" | "health" | "public";

interface RouteRule {
  /** An exact path, or a path that ends with `*` for each path below it. */
  path: string;
  methods?: readonly string[];
  class: RouteClass;
}

/** The first rule that matches applies. A server route with no rule fails the route test. */
const RULES: readonly RouteRule[] = [
  { path: "/healthz", class: "health" },
  { path: "/ping", class: "health" },
  { path: "/.well-known/*", class: "public" },
  { path: "/system/api/*", class: "system" },
  { path: "/oauth/register", class: "account" },
  { path: "/oauth/token", class: "account" },
  { path: "/api/account/organizations", class: "account" },
  { path: "/api/setup", class: "account" },
  { path: "/api/setup/token", class: "account" },
  { path: "/api/system/tick", class: "account" },
  { path: "/api/auth/bootstrap", class: "account" },
  { path: "/api/auth/invitation", class: "account" },
  { path: "/api/auth/invitation/accept", class: "account" },
  { path: "/api/auth/login", class: "account" },
  { path: "/api/auth/logout", class: "account" },
  { path: "/api/auth/owner-invite", class: "account" },
  { path: "/api/auth/password-reset", class: "account" },
  { path: "/api/auth/password-reset/request", class: "account" },
  { path: "/api/auth/verify-email", class: "account" },
  { path: "/api/auth/me", class: "organization" },
  // The person sees the client before the choice of an organization.
  { path: "/api/oauth/authorize", methods: ["GET", "HEAD"], class: "account" },
  { path: "/api/oauth/authorize", class: "organization" },
  { path: "/api/agent-credentials", class: "organization" },
  { path: "/api/api-users*", class: "organization" },
  { path: "/api/dashboards*", class: "organization" },
  { path: "/api/data-sources*", class: "organization" },
  { path: "/api/datasets*", class: "organization" },
  { path: "/api/dev-seed", class: "organization" },
  { path: "/api/invitations*", class: "organization" },
  { path: "/api/members*", class: "organization" },
  { path: "/api/refresh/*", class: "organization" },
  { path: "/api/settings", class: "organization" },
  { path: "/api/system-access", class: "organization" },
  { path: "/api/tokens*", class: "organization" },
  { path: "/api/users/me", class: "organization" },
  { path: "/api/workspaces*", class: "organization" },
  { path: "/mcp", class: "organization" },
];

function matches(rule: RouteRule, path: string, method: string): boolean {
  if (rule.methods && !rule.methods.includes(method)) return false;
  if (!rule.path.endsWith("*")) return path === rule.path;
  const base = rule.path.slice(0, -1);
  return base.endsWith("/") ? path.startsWith(base) : path === base || path.startsWith(`${base}/`);
}

/** The class of a path, or undefined for a page and for an unknown path. */
export function routeClass(pathname: string, method: string): RouteClass | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return RULES.find((rule) => matches(rule, path, method.toUpperCase()))?.class;
}
