import { APIError } from "better-auth";
import { PASSWORDLESS_FINISH_PATH, PASSWORDLESS_INVALID_PATH } from "~/lib/passwordless";
import { findAccountByEmail, normalizeEmail } from "../accounts";
import { getPasswordlessAuth } from "./auth";
import { PasswordlessConfigError, passwordlessEnabled, requireAuthSecret } from "./config";
import { type SignInDraft, signInDraft } from "./draft";
import { readEmailConfig, sendPasswordlessEmail } from "./email";
import { reservePasswordlessSend } from "./limit";
import { authRequestHeaders } from "./origin";

export type PasswordlessRequestResult =
  | { status: "sent" }
  | { status: "absent" }
  | { status: "limited"; window: "minute" | "quarter-hour" }
  | { status: "off" };

function limitWindow(error: unknown): "minute" | undefined {
  if (!(error instanceof APIError)) return undefined;
  if (error.status === 429 || error.statusCode === 429) return "minute";
  return undefined;
}

async function ensureAuthUser(
  auth: Awaited<ReturnType<typeof getPasswordlessAuth>>,
  account: { email: string; name: string },
): Promise<void> {
  const ctx = await auth.$context;
  const found = await ctx.internalAdapter.findUserByEmail(account.email);
  if (found) return;
  try {
    await ctx.internalAdapter.createUser(
      { email: account.email, name: account.name, emailVerified: true },
      { method: "magic-link" },
    );
  } catch (error) {
    const again = await ctx.internalAdapter.findUserByEmail(account.email);
    if (!again) throw error;
  }
}

/**
 * Prepares one sign-in email for an account.
 * An unknown address returns `absent` and sends no mail.
 */
export async function requestPasswordlessSignIn(input: {
  email: string;
  origin: string;
}): Promise<PasswordlessRequestResult> {
  if (!passwordlessEnabled()) return { status: "off" };
  // Fail before the account lookup so a missing key does not show who has an account.
  readEmailConfig();
  requireAuthSecret();
  const email = normalizeEmail(input.email);
  if (!(await reservePasswordlessSend(email))) {
    return { status: "limited", window: "quarter-hour" };
  }
  const account = await findAccountByEmail(email);
  if (!account) return { status: "absent" };

  const auth = await getPasswordlessAuth();
  await ensureAuthUser(auth, account);
  const headers = authRequestHeaders(input.origin);
  const draft: SignInDraft = { origin: input.origin };
  try {
    await signInDraft.run(draft, async () => {
      await auth.api.signInMagicLink({
        body: {
          email: account.email,
          callbackURL: PASSWORDLESS_FINISH_PATH,
          errorCallbackURL: PASSWORDLESS_INVALID_PATH,
        },
        headers,
      });
      await auth.api.sendVerificationOTP({
        body: { email: account.email, type: "sign-in" },
        headers,
      });
    });
  } catch (error) {
    const window = limitWindow(error);
    if (window) return { status: "limited", window };
    throw error;
  }
  if (!draft.url || !draft.code) {
    throw new PasswordlessConfigError("The sign-in email was not prepared.");
  }
  await sendPasswordlessEmail({ to: account.email, url: draft.url, code: draft.code });
  return { status: "sent" };
}
