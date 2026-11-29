import type { MergeIssue, MergeSpecErrorCode } from "./contracts.ts";

/** `invalid` means the spec cannot run. `ambiguous` means more than one spec is possible. */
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
