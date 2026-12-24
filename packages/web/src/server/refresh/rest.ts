import type { WorkspaceAuthContext } from "../http.ts";
import { json } from "../http.ts";

export function refreshJson(result: { ok: boolean; code?: string }) {
  const status = result.ok
    ? 200
    : result.code === "not_found"
      ? 404
      : result.code === "forbidden" || result.code === "role_forbidden"
        ? 403
        : 400;
  return json(result, { status });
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
