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

/**
 * Text a model can read. Each issue has a path, and the text says to try again.
 * Replace this with `formatMergeError` from `@dash/merge` when pull request 140 lands.
 */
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
