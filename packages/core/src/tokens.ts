import { API_TOKEN_PREFIX } from "./auth.ts";

const TOKEN_BODY = /^[A-Za-z0-9_-]+$/;

export function isApiTokenFormat(token: string): boolean {
  if (!token.startsWith(API_TOKEN_PREFIX)) {
    return false;
  }
  const body = token.slice(API_TOKEN_PREFIX.length);
  return body.length >= 32 && TOKEN_BODY.test(body);
}

/** An organization id and a 43-character secret. The length separates this format from a secret alone. */
const ORGANIZATION_BODY = /^o[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/;

/** The start of a token, up to 8 characters of its secret. The user compares it with a stored token. */
export function publicTokenPrefix(token: string, prefix: string = API_TOKEN_PREFIX): string {
  const marker = ORGANIZATION_BODY.test(token.slice(prefix.length)) ? 18 : 0;
  return token.slice(0, prefix.length + marker + 8);
}
