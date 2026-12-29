const URI = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const USERINFO = /\b[^\s:/@]+:[^\s/@]+@/g;
const SECRET_ASSIGN =
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key|user|username|host|hostname|server)\s*[=:]\s*\S+/gi;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const IPV6 =
  /\b(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f:]{0,}|[0-9a-f]{0,4}::[0-9a-f:]{0,}|(?=[0-9a-f:]*[a-f])(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi;
const HOSTNAME = /\b(?:localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,})(?::\d{1,5})?\b/gi;
const HOSTPORT = /\blocalhost:\d{1,5}\b/gi;
const BARE_HOSTPORT = /\b[a-z][a-z0-9-]{0,62}:\d{1,5}\b/gi;
const DRIVER_HOST =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET)\s+\S+/gi;
const USER_PHRASE = /\bfor user\s+\S+/gi;
const HOST_PHRASE = /\bhost\s+\S+/gi;
const QUOTED = /(["'])(?:\\.|(?!\1).)*\1/g;
const BRACED = /\{[^{}]{0,200}\}/g;
const ROW_CLAUSE = /\b(?:failing row contains|duplicate key|dup key|key)\b[^.]{0,120}/gi;

/** Remove hosts, URIs, credentials, and row values from a source error. */
export function sanitizeConnectionMessage(message: string, fallback: string): string {
  const cleaned = message
    .replace(URI, "[removed]")
    .replace(USERINFO, "[removed]")
    .replace(SECRET_ASSIGN, "[removed]")
    .replace(IPV4, "[removed]")
    .replace(IPV6, "[removed]")
    .replace(HOSTNAME, "[removed]")
    .replace(HOSTPORT, "[removed]")
    .replace(BARE_HOSTPORT, "[removed]")
    .replace(DRIVER_HOST, "[removed]")
    .replace(USER_PHRASE, "[removed]")
    .replace(HOST_PHRASE, "[removed]")
    .replace(QUOTED, "[removed]")
    .replace(BRACED, "[removed]")
    .replace(ROW_CLAUSE, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, 360);
}

/** Remove hosts, URIs, credentials, and row values from a refresh error. */
export function sanitizeRefreshMessage(message: string): string {
  return sanitizeConnectionMessage(message, "The refresh failed.");
}

/** Keep a failure stage inside the known stage names. */
export function safeRefreshStage(stage: string | null | undefined): string {
  if (stage === "build" || stage === "snapshot" || stage === "claim") return stage;
  return "schema";
}

/** Build a safe stage and message for a failed refresh. */
export function refreshFailureDetail(stage: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : "The refresh failed.";
  return `${safeRefreshStage(stage)}: ${sanitizeRefreshMessage(raw)}`;
}
