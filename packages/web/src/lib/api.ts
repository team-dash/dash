export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "ApiError";
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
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
    | { error?: { message?: string }; ok?: boolean; message?: string; [key: string]: unknown }
    | null;
  if (!response.ok) {
    const failedMessage =
      payload?.ok === false && typeof payload.message === "string" ? payload.message : undefined;
    throw new ApiError(
      response.status,
      payload?.error?.message ?? failedMessage ?? response.statusText,
    );
  }
  return payload as T;
}
