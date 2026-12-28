/** A login return path must stay on the consent page of this site. */
export function safeLoginPath(next: string): string {
  if (!next.startsWith("/cloud/oauth/authorize")) return "/account/";
  if (next.includes("\\") || next.includes("..")) return "/account/";
  let url: URL;
  try {
    url = new URL(next, "https://dash.invalid");
  } catch {
    return "/account/";
  }
  if (url.origin !== "https://dash.invalid") return "/account/";
  if (url.username || url.password || url.hash) return "/account/";
  if (url.pathname !== "/cloud/oauth/authorize/" && url.pathname !== "/cloud/oauth/authorize") {
    return "/account/";
  }
  return `/cloud/oauth/authorize/${url.search}`;
}
