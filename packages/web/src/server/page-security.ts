import { randomBytes } from "node:crypto";
import { multiTenancyEnabled } from "./env.ts";

/** A new nonce for the scripts of one page. An install with one organization has no policy. */
export function newPageNonce(): string | undefined {
  return multiTenancyEnabled() ? randomBytes(16).toString("base64") : undefined;
}

/**
 * Let a page run only the scripts of Dash. One address serves all
 * organizations, so an injected script can reach each organization of a person.
 */
export function securePage(response: Response, nonce: string | undefined): void {
  if (!nonce) return;
  response.headers.set("x-content-type-options", "nosniff");
  if (!response.headers.get("content-type")?.startsWith("text/html")) return;
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    // React and the charts write style attributes.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  response.headers.set("content-security-policy", policy.join("; "));
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("referrer-policy", "same-origin");
}
