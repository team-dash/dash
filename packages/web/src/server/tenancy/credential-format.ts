import { randomBytes } from "node:crypto";
import { requireOrganization } from "./context.ts";

/** `o`, the organization id, `_`, and 32 random bytes in base64url. */
const BODY = /^o([0-9a-f]{16})_[A-Za-z0-9_-]{43}$/;

/** A new secret. The id of the current organization comes before it. */
export function newCredentialBody(): string {
  return `o${requireOrganization().id}_${randomBytes(32).toString("base64url")}`;
}

/** Read the organization id from a credential body. The id proves nothing. */
export function credentialBodyOwner(body: string): string | undefined {
  return BODY.exec(body)?.[1];
}
