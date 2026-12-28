import { cookies } from "next/headers";
import type { AccountWithOrganization } from "./accounts";
import { findCloudApiTokenAccount } from "./cloud-tokens";
import { getCurrentAccount } from "./current-account";
import { findSessionAccount, SESSION_COOKIE } from "./sessions";

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

/** Session cookie or a Cloud owner token. A caller-supplied organization id is not an input. */
export async function cloudCaller(request?: Request): Promise<AccountWithOrganization | null> {
  if (request) {
    const token = bearerToken(request);
    if (token) {
      const fromToken = await findCloudApiTokenAccount(token);
      if (fromToken) return fromToken;
      const fromSession = await findSessionAccount(token);
      if (fromSession) return fromSession;
    }
  }
  try {
    return await getCurrentAccount();
  } catch {
    const cookie = request?.headers.get("cookie") ?? "";
    const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
    if (!match?.[1]) return null;
    return findSessionAccount(decodeURIComponent(match[1]));
  }
}

export async function cloudCallerFromCookies(): Promise<AccountWithOrganization | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return findSessionAccount(token);
}
