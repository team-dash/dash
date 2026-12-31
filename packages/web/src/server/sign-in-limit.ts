import { clientAddress } from "./client-address.ts";
import { multiTenancyEnabled } from "./env.ts";
import { error } from "./http.ts";
import { clearAttempts, takeAttempt } from "./limits.ts";

const WINDOW_MS = 15 * 60 * 1000;
const PER_CALLER = 10;
const PER_EMAIL = 100;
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

const callerKey = (request: Request, email: string) => `sign-in:${email}:${clientAddress(request)}`;

async function take(key: string, max: number): Promise<void> {
  if (!(await takeAttempt(key, max, WINDOW_MS))) throw new TooManyAttemptsError();
}

/**
 * Check a password under three limits: one address, one email from one
 * address, and one email from all addresses. The last limit is higher, so one
 * caller cannot lock out a different person. Each attempt counts before the
 * check, so parallel requests cannot pass a limit. A correct password clears
 * the counts of the email, but not the count of the address. An install with
 * one organization has no limit.
 */
export async function limitedPasswordCheck<T>(
  request: Request,
  email: string,
  check: () => Promise<T | undefined>,
): Promise<T | undefined> {
  if (!multiTenancyEnabled()) return check();
  await take(`sign-in-address:${clientAddress(request)}`, PER_ADDRESS);
  await take(callerKey(request, email), PER_CALLER);
  await take(`sign-in:${email}`, PER_EMAIL);
  const result = await check();
  if (result !== undefined) await forgetAttempts(request, email);
  return result;
}

/** Start the counts of an email again after the person proved the identity. */
export async function forgetAttempts(request: Request, email: string): Promise<void> {
  await clearAttempts(callerKey(request, email));
  await clearAttempts(`sign-in:${email}`);
}

/**
 * Check the password of a person who has a session. This count is separate, so
 * a caller with no session cannot use it up.
 */
export async function confirmPassword<T>(person: string, check: () => Promise<T | undefined>): Promise<T | undefined> {
  if (!multiTenancyEnabled()) return check();
  const key = `confirm-password:${person}`;
  await take(key, PER_CALLER);
  const result = await check();
  if (result !== undefined) await clearAttempts(key);
  return result;
}
