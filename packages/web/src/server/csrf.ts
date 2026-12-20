import { error, type AuthContext } from "./http.ts";

/**
 * Reject a browser mutation when the Origin or Referer does not match this host.
 * A bearer token does not use this check. A missing Origin and Referer fails closed.
 */
export function rejectCrossSiteMutation(request: Request, auth: AuthContext): Response | undefined {
  if (auth.via !== "session") return undefined;
  const expected = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === expected ? undefined : csrfRejected();
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      if (new URL(referer).origin === expected) return undefined;
    } catch {
      return csrfRejected();
    }
  }
  return csrfRejected();
}

function csrfRejected(): Response {
  return error(403, "The request origin is not valid.", "csrf_rejected");
}
