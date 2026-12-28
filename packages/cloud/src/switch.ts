/** The Cloud instance switch is on only for the exact value `true`. */
export function cloudInstancesEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/** A managed instance closes public first-admin registration. */
export function managedInstanceEnabled(value: string | undefined): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}
