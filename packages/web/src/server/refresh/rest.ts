import type { WorkspaceAuthContext } from "../http.ts";
import { json } from "../http.ts";

export function refreshJson(result: { ok: boolean; code?: string; message?: string }) {
  const status = result.ok
    ? 200
    : result.code === "not_found"
      ? 404
      : result.code === "forbidden" || result.code === "role_forbidden"
        ? 403
        : 400;
  return json(result, { status });
}

/** Map a guard auth response to the refresh error envelope. */
export async function refreshAuthFailure(response: Response): Promise<Response> {
  let code = response.status === 401 ? "unauthenticated" : "forbidden";
  let message = response.status === 401 ? "Authentication required" : "The request is not allowed.";
  try {
    const body = (await response.json()) as { error?: { code?: string; message?: string } };
    if (typeof body.error?.code === "string") code = body.error.code;
    if (typeof body.error?.message === "string") message = body.error.message;
  } catch {
    // Keep the fallback envelope when the guard body is not JSON.
  }
  return json({ ok: false, code, message }, { status: response.status });
}

export async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type { WorkspaceAuthContext };
