import { withOrganizationHeader } from "./organization.ts";

export class ApiError extends Error {
  status: number;
  code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ApiError";
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = withOrganizationHeader(init.headers);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers,
  });
  if (response.status === 204) {
    return undefined as T;
  }
  const payload = (await response.json().catch(() => null)) as
    | { error?: { message?: string; code?: string }; ok?: boolean; message?: string; [key: string]: unknown }
    | null;
  if (!response.ok) {
    const failedMessage =
      payload?.ok === false && typeof payload.message === "string" ? payload.message : undefined;
    throw new ApiError(
      response.status,
      payload?.error?.message ?? failedMessage ?? response.statusText,
      payload?.error?.code,
    );
  }
  return payload as T;
}
