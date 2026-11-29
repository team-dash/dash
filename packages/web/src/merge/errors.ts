export {
  MergeExecutionError,
  MergeSpecError,
  formatMergeError,
  mergeToolError,
} from "@dash/merge";
export type { MergeIssue, MergeSpecErrorCode, MergeToolError } from "@dash/merge";

/** A dataset or export failure. `code` is the service code, such as `export_unsupported`. */
export class DatasetServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "DatasetServiceError";
    this.code = code;
  }
}
