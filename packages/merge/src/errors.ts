import { QueryValidationError } from "@dash/core";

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

/** A tool error. `message` is safe to show. It does not include driver text. */
export interface MergeToolError {
  code: MergeSpecErrorCode | "failed";
  message: string;
  issues: MergeIssue[];
}

/**
 * Turn a thrown value into a tool error.
 * A spec error keeps its code and issues. Any other error uses `failed`.
 */
export function mergeToolError(error: unknown): MergeToolError {
  if (error instanceof MergeSpecError) {
    return { code: error.code, message: formatMergeError(error), issues: [...error.issues] };
  }
  if (error instanceof MergeExecutionError) {
    return { code: "failed", message: error.message, issues: [] };
  }
  if (error instanceof QueryValidationError) {
    return { code: "invalid", message: error.message, issues: [{ path: "", message: error.message }] };
  }
  if (error instanceof Error && error.message === "Data source not found") {
    const message = "The data source was not found. Call list_data_sources and use one of those ids.";
    return { code: "failed", message, issues: [{ path: "dataSourceId", message }] };
  }
  return {
    code: "failed",
    message: "The merge could not run. Check the data source ids and the resource names.",
    issues: [],
  };
}
