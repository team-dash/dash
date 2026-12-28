/** A Cloud operation failed with a stable code. */
export class CloudOpError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CloudOpError";
    this.code = code;
  }
}

export function fail(code: string, message: string): never {
  throw new CloudOpError(code, message);
}

export function asFailure(error: unknown): { ok: false; code: string; message: string } {
  if (error instanceof CloudOpError) {
    return { ok: false, code: error.code, message: error.message };
  }
  if (error instanceof Error && error.name === "CloudInstancesDisabledError") {
    return { ok: false, code: "not_found", message: "Not found." };
  }
  if (error instanceof Error && error.name === "HostnameTakenError") {
    return { ok: false, code: "hostname_taken", message: "This hostname is already reserved." };
  }
  if (error instanceof Error && error.name === "ProvisionError" && "code" in error) {
    const code = String((error as { code: string }).code);
    return { ok: false, code, message: error.message };
  }
  if (error instanceof Error && error.name === "CloudOpError" && "code" in error) {
    const code = String((error as { code: string }).code);
    return { ok: false, code, message: error.message };
  }
  return { ok: false, code: "operation_failed", message: "The operation failed." };
}
