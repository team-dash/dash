/** Default live instance count for one organization. */
export const DEFAULT_MAX_INSTANCES_PER_ORG = 5;

/** Default grace period before a soft delete becomes final, in milliseconds. */
export const DEFAULT_DELETE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Default app version when the operator sets none. */
export const DEFAULT_APP_VERSION = "0.0.0";

/** Read a positive integer limit. An invalid value uses the default. */
export function maxInstancesPerOrg(value: string | undefined): number {
  const parsed = Number.parseInt((value ?? "").trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MAX_INSTANCES_PER_ORG;
  return parsed;
}

/** Read the delete grace period. An invalid value uses the default. */
export function deleteGraceMs(value: string | undefined): number {
  const parsed = Number.parseInt((value ?? "").trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_DELETE_GRACE_MS;
  return parsed;
}

/** Read the recorded app version. An empty value uses the default. */
export function cloudAppVersion(value: string | undefined): string {
  const version = (value ?? "").trim();
  return version || DEFAULT_APP_VERSION;
}

/** True when the instance still counts toward the organization limit. */
export function instanceCountsTowardLimit(status: string, hostnameReleasedAt: string | null): boolean {
  return status !== "deleted" && !hostnameReleasedAt;
}
