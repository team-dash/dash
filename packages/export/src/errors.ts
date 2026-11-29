import type { DataSourceKind } from "@dash/core";

export class ExportUnsupportedError extends Error {
  readonly code = "export_unsupported" as const;
  readonly kind: DataSourceKind;

  constructor(kind: DataSourceKind, message: string) {
    super(message);
    this.name = "ExportUnsupportedError";
    this.kind = kind;
  }
}

/** The destination already has an object, and the mode does not change it. */
export class ExportConflictError extends Error {
  readonly code = "export_conflict" as const;

  constructor(message: string) {
    super(message);
    this.name = "ExportConflictError";
  }
}

/** The model may set `confirmReplace` only after the user agrees. */
export const REPLACE_CONFIRMATION_MESSAGE =
  "Replace deletes existing rows. Set confirmReplace to true only after the user agrees.";

/** Replace would delete rows, and the caller did not confirm that action. */
export class ExportConfirmationError extends Error {
  readonly code = "export_confirmation" as const;

  constructor(message = REPLACE_CONFIRMATION_MESSAGE) {
    super(message);
    this.name = "ExportConfirmationError";
  }
}

/** The dataset or the destination schema cannot be written. */
export class ExportSchemaError extends Error {
  readonly code = "export_schema" as const;

  constructor(message: string) {
    super(message);
    this.name = "ExportSchemaError";
  }
}

/** The destination rejected the write. The message has no secrets. */
export class ExportFailedError extends Error {
  readonly code = "export_failed" as const;

  constructor(message: string) {
    super(message);
    this.name = "ExportFailedError";
  }
}

export function isExportError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof ExportUnsupportedError ||
    error instanceof ExportConflictError ||
    error instanceof ExportConfirmationError ||
    error instanceof ExportSchemaError ||
    error instanceof ExportFailedError
  );
}

/** Remove passwords and connection strings from a destination error. */
export function scrubMessage(message: string, secrets: readonly string[]): string {
  let text = message;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      text = text.split(secret).join("[redacted]");
    }
  }
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1[redacted]@");
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    throw reason instanceof Error ? reason : new Error("Export stopped.");
  }
}

export function asExportError(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause)) {
    return cause;
  }
  if (cause instanceof Error && cause.name === "QueryValidationError") {
    return cause;
  }
  const message = cause instanceof Error ? cause.message : "The export failed.";
  return new ExportFailedError(scrubMessage(message, secrets));
}
