import { BETTER_AUTH_BASE_PATH } from "~/lib/passwordless";
import { getPasswordlessAuth } from "./auth";
import { PasswordlessConfigError, passwordlessEnabled } from "./config";

const PUBLIC_PATHS: Record<string, ReadonlySet<string>> = {
  GET: new Set(["/magic-link/verify"]),
  POST: new Set(["/sign-in/email-otp"]),
};

/** The Better Auth path without the base path and without a trailing slash. */
export function passwordlessRequestPath(request: Request): string {
  const url = new URL(request.url);
  let path = url.pathname;
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  if (path === BETTER_AUTH_BASE_PATH) return "/";
  if (path.startsWith(`${BETTER_AUTH_BASE_PATH}/`)) return path.slice(BETTER_AUTH_BASE_PATH.length);
  return path;
}

/** True for the link check and the code check. Other Better Auth paths stay closed. */
export function isPublicPasswordlessPath(method: string, path: string): boolean {
  return PUBLIC_PATHS[method]?.has(path) ?? false;
}

function jsonError(status: number, message: string): Response {
  return Response.json({ error: { message } }, { status });
}

/** Handles a public Better Auth request. Send paths stay on the server action. */
export async function handleBetterAuth(request: Request): Promise<Response> {
  if (!passwordlessEnabled()) return jsonError(404, "Passwordless sign-in is off.");
  const path = passwordlessRequestPath(request);
  if (!isPublicPasswordlessPath(request.method, path)) return jsonError(404, "Not found.");
  try {
    const auth = await getPasswordlessAuth();
    return await auth.handler(request);
  } catch (error) {
    if (error instanceof PasswordlessConfigError) return jsonError(503, error.message);
    throw error;
  }
}
