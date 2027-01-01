export const INVITE_PATH = "/invite";

/** The token of a link is in the URL fragment. Browsers do not send that part to the server or in `Referer`. */
const TOKEN = /^[A-Za-z0-9._-]{16,200}$/;

/** The token of an emailed link or an invitation link from `location.hash`, or null when the fragment is missing or malformed. */
export function linkTokenFromHash(hash: string): string | null {
  const value = hash.replace(/^#/, "").trim();
  return TOKEN.test(value) ? value : null;
}
