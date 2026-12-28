/** An immutable instance id. The server creates it. The caller does not supply it. */
export function newInstanceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Atlas database names on Free and Flex are at most 38 bytes. */
export function databaseNameForInstance(instanceId: string): string {
  return `dash_${instanceId}`.slice(0, 38);
}

/** True when the name is an instance database that this process created. */
export function isInstanceDatabaseName(name: string): boolean {
  return /^dash_[0-9a-f]{32}$/.test(name);
}
