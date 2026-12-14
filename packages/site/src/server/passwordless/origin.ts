import { PasswordlessConfigError } from "./config";

const HOST = /^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;

/** Builds the public origin from proxy headers. The host must be a DNS name or localhost. */
export function originFromHeaders(headerList: Headers): string {
  const protoHeader = headerList.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const hostHeader =
    headerList.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    headerList.get("host")?.trim() ||
    "";
  const proto = protoHeader === "https" || protoHeader === "http" ? protoHeader : "http";
  if (!HOST.test(hostHeader)) {
    throw new PasswordlessConfigError("The request host is not valid.");
  }
  return `${proto}://${hostHeader}`;
}

/** Replaces the host of a Better Auth URL with the public origin. */
export function toPublicUrl(url: string, origin: string): string {
  const source = new URL(url);
  const target = new URL(origin);
  source.protocol = target.protocol;
  source.host = target.host;
  return source.toString();
}

/** The origin for a redirect. A bad host falls back to the request URL. */
export function publicOrigin(request: Request): string {
  try {
    return originFromHeaders(request.headers);
  } catch {
    return new URL(request.url).origin;
  }
}

/** Headers for a Better Auth server call. The origin is the public site. */
export function authRequestHeaders(origin: string): Headers {
  const url = new URL(origin);
  const headers = new Headers();
  headers.set("origin", origin);
  headers.set("host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  headers.set("x-forwarded-host", url.host);
  return headers;
}
