const SECRET_TEXT =
  /(?:mongodb(?:\+srv)?|postgres(?:ql)?|mysql|redis|amqp):\/\/\S+|(?:password|passwd|pwd|secret|token)\s*[=:]\s*\S+|\/\/[^/\s:]+:[^/\s@]+@/gi;

/** Remove credentials and connection strings from a refresh error. */
export function sanitizeRefreshMessage(message: string): string {
  const cleaned = message.replace(SECRET_TEXT, "[removed]").replace(/\s+/g, " ").trim();
  if (!cleaned) return "The refresh failed.";
  return cleaned.slice(0, 240);
}

/** Build a safe stage and message for a failed refresh. */
export function refreshFailureDetail(stage: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : "The refresh failed.";
  return `${stage}: ${sanitizeRefreshMessage(raw)}`;
}
