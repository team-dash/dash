import { isProduction } from "../env";

/** The link expires after this many seconds. This is the Better Auth default. */
export const MAGIC_LINK_EXPIRES_SECONDS = 60 * 5;

/** The code expires after this many seconds. This is the Better Auth default. */
export const EMAIL_OTP_EXPIRES_SECONDS = 60 * 5;

/** The code has this many digits. This is the Better Auth default. */
export const EMAIL_OTP_LENGTH = 6;

/** A code accepts this many wrong tries. This is the Better Auth default. */
export const EMAIL_OTP_ATTEMPTS = 3;

/** Requests for a link in one window. This is the Better Auth default. */
export const MAGIC_LINK_LIMIT = { window: 60, max: 5 } as const;

/** Requests for a code in one window. This is the Better Auth default. */
export const EMAIL_OTP_LIMIT = { window: 60, max: 3 } as const;

/** Cookie name prefix for the short-lived Better Auth session. */
export const AUTH_COOKIE_PREFIX = "dash_cloud_auth";

/** Hosts that can send a sign-in email and accept the code. */
export const PASSWORDLESS_ORIGINS = [
  "https://dev.dash.io",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
] as const;

const SECRET_MIN_LENGTH = 32;

/** A sign-in email cannot be sent because a setting is missing or not valid. */
export class PasswordlessConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordlessConfigError";
  }
}

/** True when the sign-in link and the code are on. The default is off. */
export function passwordlessEnabled(): boolean {
  return process.env.AUTH_PASSWORDLESS?.trim().toLowerCase() === "true";
}

/**
 * Returns the secret Better Auth uses to sign its short-lived session.
 * Call this at send time. A missing secret does not stop process start.
 */
export function requireAuthSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (!secret) throw new PasswordlessConfigError("BETTER_AUTH_SECRET is not set.");
  if (secret.length < SECRET_MIN_LENGTH) {
    throw new PasswordlessConfigError("BETTER_AUTH_SECRET must have 32 or more characters.");
  }
  return secret;
}

/** The session cookie Better Auth sets. Production adds the `__Secure-` prefix. */
export function authSessionCookieName(): string {
  const secure = isProduction() ? "__Secure-" : "";
  return `${secure}${AUTH_COOKIE_PREFIX}.session_token`;
}
