/** Better Auth base path. The browser calls this path for the code check. */
export const BETTER_AUTH_BASE_PATH = "/api/better-auth";

/** The route that turns a Better Auth session into a Dash Cloud session. */
export const PASSWORDLESS_FINISH_PATH = "/api/auth/passwordless/finish/";

/** The login page after a link that is expired or already used. */
export const PASSWORDLESS_INVALID_PATH = "/login/?passwordless=invalid";

/** The state that the sign-in email form keeps between submits. */
export type PasswordlessFormState = {
  error?: string;
  sent?: boolean;
  email?: string;
};
