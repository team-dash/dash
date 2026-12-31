const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Names that a customer instance cannot use as a slug. */
export const RESERVED_INSTANCE_SLUGS = ["www", "mcp", "api", "demo", "app", "dev", "cloud"] as const;

const RESERVED = new Set<string>(RESERVED_INSTANCE_SLUGS);

/**
 * Normalize a Host header or a hostname.
 * The result has no port, no trailing dot, and no letter case.
 */
export function normalizeHostname(input: string): string | undefined {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed.includes("/") || trimmed.includes(" ") || trimmed.includes("@")) {
    return undefined;
  }
  const withoutPort = trimmed.startsWith("[")
    ? undefined
    : trimmed.includes(":")
      ? trimmed.slice(0, trimmed.lastIndexOf(":"))
      : trimmed;
  if (!withoutPort) return undefined;
  const host = withoutPort.endsWith(".") ? withoutPort.slice(0, -1) : withoutPort;
  if (!host || host.length > 253) return undefined;
  const labels = host.split(".");
  if (labels.some((label) => !LABEL.test(label))) return undefined;
  return host;
}

/** Read the configured base domain. The value is not a fixed name in code. */
export function cloudBaseDomain(value: string | undefined): string | undefined {
  const host = normalizeHostname(value ?? "");
  if (!host || !host.includes(".")) return undefined;
  return host;
}

/** True when the slug uses only the allowed characters and is not reserved. */
export function isAllowedInstanceSlug(slug: string): boolean {
  return LABEL.test(slug) && !RESERVED.has(slug);
}

/** Build a slug from a display name. The result can be empty. */
export function slugFromDisplayName(displayName: string): string | undefined {
  const slug = displayName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/g, "");
  return isAllowedInstanceSlug(slug) ? slug : undefined;
}

/** Join a slug and the configured base domain. */
export function instanceHostname(slug: string, baseDomain: string): string | undefined {
  if (!isAllowedInstanceSlug(slug)) return undefined;
  const domain = cloudBaseDomain(baseDomain);
  if (!domain) return undefined;
  return `${slug}.${domain}`;
}

/**
 * Read the instance slug from a host under the base domain.
 * A custom domain, the apex, a reserved name, and a deeper name return undefined.
 */
export function instanceSlugFromHost(
  hostHeader: string,
  baseDomain: string,
): string | undefined {
  const host = normalizeHostname(hostHeader);
  const domain = cloudBaseDomain(baseDomain);
  if (!host || !domain) return undefined;
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return undefined;
  const slug = host.slice(0, -suffix.length);
  if (!slug || slug.includes(".")) return undefined;
  if (!isAllowedInstanceSlug(slug)) return undefined;
  return slug;
}
