import { findAccountByEmail } from "../accounts";
import { createSession } from "../sessions";
import { getPasswordlessAuth } from "./auth";
import { PasswordlessConfigError, passwordlessEnabled } from "./config";

export type ExchangeResult =
  | { ok: true; token: string; expiresAt: Date }
  | { ok: false; reason: "off" | "invalid" | "unconfigured"; message: string };

/**
 * Turns a Better Auth session into a Dash Cloud session.
 * The Better Auth session is then removed.
 */
export async function exchangePasswordlessSession(request: Request): Promise<ExchangeResult> {
  if (!passwordlessEnabled()) {
    return { ok: false, reason: "off", message: "Passwordless sign-in is off." };
  }
  let auth: Awaited<ReturnType<typeof getPasswordlessAuth>>;
  try {
    auth = await getPasswordlessAuth();
  } catch (error) {
    if (error instanceof PasswordlessConfigError) {
      return { ok: false, reason: "unconfigured", message: error.message };
    }
    throw error;
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return {
      ok: false,
      reason: "invalid",
      message: "The sign-in link is not valid, or it expired.",
    };
  }
  const account = await findAccountByEmail(session.user.email);
  if (!account) {
    return {
      ok: false,
      reason: "invalid",
      message: "The sign-in link is not valid, or it expired.",
    };
  }
  const created = await createSession(account.id);
  try {
    const ctx = await auth.$context;
    await ctx.adapter.deleteMany({
      model: "session",
      where: [{ field: "userId", value: session.user.id }],
    });
  } catch (error) {
    console.error("The short-lived sign-in session was not removed", error);
  }
  return { ok: true, token: created.token, expiresAt: created.expiresAt };
}
