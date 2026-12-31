import { defaultParseSearch, defaultStringifySearch } from "@tanstack/react-router";

export const ORGANIZATION_HEADER = "x-dash-organization-id";

const ORGANIZATION_ID = /^[0-9a-f]{16}$/;

/** The organization id in a `location.search` value, or undefined. */
export function organizationFromSearch(search: string): string | undefined {
  // Read the raw value. The router parser changes an id with only digits into a number.
  const value = new URLSearchParams(search).get("organization")?.replace(/^"|"$/g, "");
  return value && ORGANIZATION_ID.test(value) ? value : undefined;
}

let pageOrganization: { id: string | undefined } | undefined;

/**
 * The organization of this page. It is set once, when the page loads. Each
 * request names it, so an open form saves to the organization that it was
 * opened in. A different organization needs a full page load.
 */
export function pageOrganizationId(): string | undefined {
  if (typeof window === "undefined") return undefined;
  pageOrganization ??= { id: organizationFromSearch(window.location.search) };
  return pageOrganization.id;
}

export function withOrganizationHeader(init?: HeadersInit): Headers {
  const headers = new Headers(init);
  const id = pageOrganizationId();
  if (id && !headers.has(ORGANIZATION_HEADER)) headers.set(ORGANIZATION_HEADER, id);
  return headers;
}

/** The same address in a different organization. The workspace goes away, because its id has no meaning there. */
export function organizationHref(href: string, organizationId: string): string {
  const url = new URL(href, "http://dash.invalid");
  const { workspace, ...search } = defaultParseSearch(url.search) as Record<string, unknown>;
  const same = organizationFromSearch(url.search) === undefined;
  url.search = defaultStringifySearch({ ...search, ...(same ? { workspace } : {}), organization: organizationId });
  return `${url.pathname}${url.search}${url.hash}`;
}
