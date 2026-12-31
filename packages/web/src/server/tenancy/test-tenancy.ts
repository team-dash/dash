import { vi } from "vitest";
import { createRouter } from "@tanstack/react-router";
import { QueryClient } from "@tanstack/react-query";
import { routeTree } from "../../routeTree.gen.ts";
import { createSession } from "../auth.ts";
import { SESSION_COOKIE } from "../http.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { addMember, createAccount, type AccountDoc } from "./accounts.ts";
import type { OrganizationRef } from "./context.ts";
import { createOrganization } from "./provisioning.ts";
import { ORGANIZATION_HEADER, withRequestTenant } from "./request.ts";

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

export interface ServerRoute {
  path: string;
  handlers: Record<string, Handler>;
}

/** Each route file that answers requests on the server. */
export function serverRoutes(): ServerRoute[] {
  const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
  return Object.entries(router.routesByPath).flatMap(([path, route]) => {
    const handlers = (route as { options: { server?: { handlers?: Record<string, Handler> } } }).options.server
      ?.handlers;
    return handlers ? [{ path, handlers }] : [];
  });
}

let routes: ServerRoute[] | undefined;

function findRoute(pathname: string): { route: ServerRoute; params: Record<string, string> } {
  routes ??= serverRoutes();
  const matches = routes.flatMap((route) => {
    const pattern = route.path.replace(/[.]/g, "\\.").replace(/\/\$(\w+)/g, "/(?<$1>[^/]+)").replace(/\/$/, "");
    const match = new RegExp(`^${pattern}/?$`).exec(pathname);
    return match ? [{ route, params: { ...match.groups } }] : [];
  });
  matches.sort((left, right) => Object.keys(left.params).length - Object.keys(right.params).length);
  if (!matches[0]) throw new Error(`No server route for ${pathname}`);
  return matches[0];
}

export interface Caller {
  cookie?: string;
  organization?: string;
  token?: string;
  headers?: Record<string, string>;
  /** Send no `Origin` header, as a script does. A browser always sends one with a write. */
  noOrigin?: boolean;
}

/** Send one request through the tenant middleware to the real route handler. */
export async function send(method: string, path: string, caller: Caller = {}, body?: unknown): Promise<Response> {
  const url = new URL(path, "http://localhost:3000");
  const request = new Request(url, {
    method,
    headers: {
      host: "localhost:3000",
      ...(caller.noOrigin ? {} : { origin: "http://localhost:3000" }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(caller.cookie ? { cookie: caller.cookie } : {}),
      ...(caller.organization ? { [ORGANIZATION_HEADER]: caller.organization } : {}),
      ...(caller.token ? { authorization: `Bearer ${caller.token}` } : {}),
      ...caller.headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { route, params } = findRoute(url.pathname);
  return withRequestTenant(request, () => route.handlers[method]!({ request, params }));
}

let printed: string[] = [];

/** With no email settings, development prints each email. Keep the text for `emailedToken`. */
export function captureEmails(): void {
  printed = [];
  vi.spyOn(console, "info").mockImplementation((text: unknown) => void printed.push(String(text)));
}

export function emailsTo(address: string): string[] {
  return printed.filter((text) => text.includes(`Email to ${address}\n`));
}

/** The token in the last email to this address. Dash can send an email after the response. */
export async function emailedToken(address: string, path: string): Promise<string> {
  return vi.waitFor(() => {
    const link = new RegExp(`http://localhost:3000${path}#(\\S+)`).exec(emailsTo(address).at(-1) ?? "");
    if (!link?.[1]) throw new Error(`No email to ${address} has a link to ${path}`);
    return link[1];
  });
}

export async function useFreshTenancy(): Promise<void> {
  captureEmails();
  await useFreshAppDatabase();
  process.env.DASH_MULTI_TENANCY = "true";
}

export async function destroyTenancy(): Promise<void> {
  await destroyAppDatabase();
  process.env.DASH_MULTI_TENANCY = "false";
  vi.restoreAllMocks();
}

export interface TestPerson {
  account: AccountDoc;
  cookie: string;
}

export const TEST_PASSWORD = "correct horse battery";

export async function createPerson(name: string): Promise<TestPerson> {
  const account = await createAccount({ email: `${name}@example.com`, name, password: TEST_PASSWORD });
  return { account, cookie: `${SESSION_COOKIE}=${await createSession(account._id)}` };
}

export async function createTestOrganization(name: string, admin: TestPerson): Promise<OrganizationRef> {
  const organization = await createOrganization(name);
  await addMember(organization, admin.account, "admin");
  return organization;
}
