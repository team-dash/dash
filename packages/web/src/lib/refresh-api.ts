import { withOrganizationHeader } from "./organization.ts";

export type RefreshResult<T> = ({ ok: true } & T) | { ok: false; code: string; message: string };

/** Call a refresh REST path and keep the `{ok:false, code, message}` envelope. */
export async function refreshRequest<T>(
  workspaceId: string,
  path: string,
  init: RequestInit = {},
): Promise<RefreshResult<T>> {
  const headers = withOrganizationHeader(init.headers);
  headers.set("x-dash-workspace-id", workspaceId);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  const payload = (await response.json().catch(() => null)) as RefreshResult<T> | null;
  if (payload && typeof payload === "object" && "ok" in payload) return payload;
  return { ok: false, code: "invalid_request", message: "Dash could not read the refresh result." };
}
