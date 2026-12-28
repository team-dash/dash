/** The Cloud instance switch is on only for the exact value `true`. */
export function cloudInstancesEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/** The Cloud MCP gateway switch is on only for the exact value `true`. */
export function cloudGatewayEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/** Both Cloud switches must be on before the gateway accepts a request. */
export function cloudGatewayPathEnabled(
  instancesValue: string | undefined,
  gatewayValue: string | undefined,
): boolean {
  return cloudInstancesEnabled(instancesValue) && cloudGatewayEnabled(gatewayValue);
}

/** A managed instance closes public first-admin registration. */
export function managedInstanceEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}
