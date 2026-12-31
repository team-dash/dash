import { clientAddress } from "./client-address.ts";
import { multiTenancyEnabled } from "./env.ts";
import { error } from "./http.ts";
import { clearAttempts, takeAttempt } from "./limits.ts";

const WINDOW_MS = 15 * 60 * 1000;
const PER_EMAIL = 10;
const PER_ADDRESS = 100;

export class TooManyAttemptsError extends Error {
  constructor() {
    super("Too many attempts. Try again in 15 minutes.");
    this.name = "TooManyAttemptsError";
  }
}

/** The answer for too many attempts. A different error continues. */
export function tooManyAttempts(cause: unknown): Response {
  if (cause instanceof TooManyAttemptsError) return error(429, cause.message, "too_many_attempts");
  throw cause;
}

/**
 * Check a password under a limit for the email and for the client address.
 * Each attempt counts before the check, so parallel requests cannot pass the
 * limit. A correct password clears the count of the email, but not the count
 * of the address. An install with one organization has no limit.
 */
export async function limitedPasswordCheck<T>(
  request: Request,
  email: string,
  check: () => Promise<T | undefined>,
): Promise<T | undefined> {
  if (!multiTenancyEnabled()) return check();
  const key = `sign-in:${email}`;
  if (!(await takeAttempt(`sign-in-address:${clientAddress(request)}`, PER_ADDRESS, WINDOW_MS))) {
    throw new TooManyAttemptsError();
  }
  if (!(await takeAttempt(key, PER_EMAIL, WINDOW_MS))) throw new TooManyAttemptsError();
  const result = await check();
  if (result !== undefined) await clearAttempts(key);
  return result;
}
