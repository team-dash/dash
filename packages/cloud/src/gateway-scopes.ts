/** Gateway scopes that a user can grant to an MCP client. */
export const GATEWAY_SCOPES = [
  "dashboard:read",
  "data:query",
  "dashboard:write",
  "dataset:export",
] as const;

export type GatewayScope = (typeof GATEWAY_SCOPES)[number];

export function isGatewayScope(value: string): value is GatewayScope {
  return (GATEWAY_SCOPES as readonly string[]).includes(value);
}

/** Keep known scopes. Drop unknown values. */
export function parseGatewayScopes(value: string | null | undefined): GatewayScope[] {
  const requested = (value ?? "")
    .split(" ")
    .map((item) => item.trim())
    .filter(Boolean);
  const unique: GatewayScope[] = [];
  for (const scope of GATEWAY_SCOPES) {
    if (requested.includes(scope)) unique.push(scope);
  }
  return unique;
}

/** Instance token scopes that match a gateway grant. */
export function instanceScopesForGateway(scopes: readonly GatewayScope[]): Array<"read" | "write" | "mcp"> {
  const write = scopes.includes("dashboard:write") || scopes.includes("dataset:export");
  return write ? ["read", "write", "mcp"] : ["read", "mcp"];
}

export function hasGatewayScope(scopes: readonly string[], scope: GatewayScope): boolean {
  return scopes.includes(scope);
}
