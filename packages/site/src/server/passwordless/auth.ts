import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { BETTER_AUTH_BASE_PATH } from "~/lib/passwordless";
import { getDb } from "../db";
import { cloudMongoUri, isProduction } from "../env";
import {
  AUTH_COOKIE_PREFIX,
  PASSWORDLESS_ORIGINS,
  passwordlessEnabled,
  requireAuthSecret,
} from "./config";
import { signInDraft } from "./draft";
import { toPublicUrl } from "./origin";
import { createPasswordlessPlugins } from "./plugins";

async function captureMagicLink(data: { url: string }): Promise<void> {
  const draft = signInDraft.getStore();
  if (!draft) throw new Error("The sign-in email is not ready.");
  draft.url = toPublicUrl(data.url, draft.origin);
}

async function captureCode(data: { otp: string; type: string }): Promise<void> {
  if (data.type !== "sign-in") return;
  const draft = signInDraft.getStore();
  if (!draft) throw new Error("The sign-in email is not ready.");
  draft.code = data.otp;
}

function createAuth(db: Awaited<ReturnType<typeof getDb>>, secret: string) {
  return betterAuth({
    appName: "Dash Cloud",
    basePath: BETTER_AUTH_BASE_PATH,
    secret,
    baseURL: {
      allowedHosts: ["dev.dash.io", "localhost:3001", "127.0.0.1:3001"],
      fallback: "https://dev.dash.io",
      protocol: "auto",
    },
    trustedOrigins: [...PASSWORDLESS_ORIGINS],
    database: mongodbAdapter(db, { transaction: false }),
    emailAndPassword: { enabled: false },
    user: { modelName: "auth_user" },
    session: { modelName: "auth_session" },
    account: { modelName: "auth_account" },
    verification: { modelName: "auth_verification" },
    rateLimit: { enabled: true },
    advanced: {
      cookiePrefix: AUTH_COOKIE_PREFIX,
      useSecureCookies: isProduction(),
      trustedProxyHeaders: true,
      skipTrailingSlashes: true,
      database: { generateId: "uuid", validateSchema: false },
    },
    plugins: createPasswordlessPlugins({
      sendMagicLink: captureMagicLink,
      sendVerificationOTP: captureCode,
    }),
  });
}

let cached: { key: string; auth: ReturnType<typeof createAuth> } | undefined;

/** Drops the cached Better Auth instance. Tests call this after each case. */
export function resetPasswordlessAuthForTests(): void {
  cached = undefined;
}

/**
 * Returns the Better Auth instance for the current database.
 * The first call reads the secret. Import of this module does not.
 */
export async function getPasswordlessAuth() {
  if (!passwordlessEnabled()) {
    throw new Error("Passwordless sign-in is off.");
  }
  const secret = requireAuthSecret();
  const uri = cloudMongoUri();
  const key = `${uri}\0${secret}`;
  if (cached?.key === key) return cached.auth;
  const auth = createAuth(await getDb(), secret);
  cached = { key, auth };
  return auth;
}
