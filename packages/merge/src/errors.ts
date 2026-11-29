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
