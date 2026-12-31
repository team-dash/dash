import { needsEmailVerification, passwordHashOf, sendVerificationEmail } from "./account-email.ts";
import { createSession, deleteSessionByToken } from "./auth.ts";
import { EmailNotSentError } from "./email.ts";
import { getEnv } from "./env.ts";
import { error, json, sessionCookie } from "./http.ts";

/**
 * Start a session for a person who proved the password. A person with no
 * confirmed email address gets an email and no session. `passwordHash` is the
 * hash from before the check. A new password can arrive during the check, and
 * the old one must then not start a session.
 */
export async function signInResponse(
  user: { id: string },
  { status = 200, passwordHash }: { status?: number; passwordHash?: string } = {},
): Promise<Response> {
  if (await needsEmailVerification(user.id)) {
    try {
      await sendVerificationEmail(user.id);
    } catch (cause) {
      if (cause instanceof EmailNotSentError) return error(502, cause.message, "email_not_sent");
      throw cause;
    }
    return error(
      403,
      "Confirm your email address first. Open the link in the email that Dash sent to you.",
      "email_unverified",
    );
  }
  const token = await createSession(user.id);
  if (passwordHash !== undefined && (await passwordHashOf({ _id: user.id })) !== passwordHash) {
    await deleteSessionByToken(token);
    return error(401, "Invalid email or password", "invalid_credentials");
  }
  return json({ user }, { status, headers: { "set-cookie": sessionCookie(token, getEnv().isProduction) } });
}
