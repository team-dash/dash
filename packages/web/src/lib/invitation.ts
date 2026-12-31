export const INVITE_PATH = "/invite";

const TOKEN = /^[A-Za-z0-9._-]{16,200}$/;

/**
 * Invitation links carry the token in the URL fragment. Browsers do not send
 * the fragment to the server or in `Referer`, so it stays out of access logs.
 */
export function invitationUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, "")}${INVITE_PATH}#${token}`;
}

/** The token of an emailed link or an invitation link from `location.hash`, or null when the fragment is missing or malformed. */
export function linkTokenFromHash(hash: string): string | null {
  const value = hash.replace(/^#/, "").trim();
  return TOKEN.test(value) ? value : null;
}
