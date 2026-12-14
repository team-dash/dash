import { createAuthClient } from "better-auth/client";
import { emailOTPClient, magicLinkClient } from "better-auth/client/plugins";
import { BETTER_AUTH_BASE_PATH } from "./passwordless";

/** Client plugins for the sign-in link and the sign-in code. */
export const passwordlessClientPlugins = [magicLinkClient(), emailOTPClient()];

function clientBaseURL(): string {
  if (typeof window !== "undefined" && window.location?.origin) return window.location.origin;
  return "http://localhost:3001";
}

/** Browser client for the code check. It does not import the database adapter. */
export const authClient = createAuthClient({
  baseURL: clientBaseURL(),
  basePath: BETTER_AUTH_BASE_PATH,
  plugins: passwordlessClientPlugins,
  fetchOptions: {
    customFetchImpl: (input, init) => globalThis.fetch(input, init),
  },
});
