/** `invalid` means the spec cannot run. `malformed` means the text is not JSON. `ambiguous` means more than one spec is possible. */
export type MergeSpecErrorCode = "invalid" | "malformed" | "ambiguous";

export interface MergeIssue {
  path: string;
  message: string;
}

export class MergeSpecError extends Error {
  readonly code: MergeSpecErrorCode;
  readonly issues: readonly MergeIssue[];

  constructor(code: MergeSpecErrorCode, message: string, issues: readonly MergeIssue[] = []) {
    super(message);
    this.name = "MergeSpecError";
    this.code = code;
    this.issues = issues;
  }
}

export class MergeExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeExecutionError";
  }
}

/** Text a model can read. Each issue has a path, and the text says to try again. */
export function formatMergeError(error: MergeSpecError | MergeExecutionError): string {
  if (error instanceof MergeExecutionError || error.issues.length === 0) {
    return error.message;
  }
  const lines = [`The merge spec is ${error.code}.`, "Fix the spec and try again."];
  for (const issue of error.issues) {
    lines.push(issue.path ? `${issue.path}: ${issue.message}` : issue.message);
  }
  return lines.join("\n");
}
