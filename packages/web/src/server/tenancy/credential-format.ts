import { randomBytes } from "node:crypto";
import { multiTenancyEnabled } from "../env.ts";
import { requireOrganization } from "./context.ts";

/** 32 random bytes in base64url. */
const SECRET_LENGTH = 43;
/** `o`, 16 hexadecimal characters, and `_`. */
const MARKER_LENGTH = 18;
const MARKER = /^o([0-9a-f]{16})_/;

/** A new secret. In multi-tenant mode, the id of the current organization comes before it. */
export function newCredentialBody(): string {
  const secret = randomBytes(32).toString("base64url");
  return multiTenancyEnabled() ? `o${requireOrganization().id}_${secret}` : secret;
}

export type CredentialOwner = { kind: "organization"; id: string } | { kind: "main" };

/**
 * Read the organization id from a credential body. The two formats have
 * different fixed lengths. A secret can contain `_`, so a split is not safe.
 */
export function credentialBodyOwner(body: string): CredentialOwner | undefined {
  if (body.length === SECRET_LENGTH) return { kind: "main" };
  if (body.length !== MARKER_LENGTH + SECRET_LENGTH) return undefined;
  const id = MARKER.exec(body)?.[1];
  return id ? { kind: "organization", id } : undefined;
}
