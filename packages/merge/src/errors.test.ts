import { QueryValidationError } from "@dash/core";
import { describe, expect, it } from "vitest";
import { MergeExecutionError, MergeSpecError, mergeToolError } from "./errors.ts";

describe("mergeToolError", () => {
  it("lists each spec issue and tells the model to try again", () => {
    const error = new MergeSpecError("invalid", "Join key types differ.", [
      { path: "keys.0", message: "Join key types differ. Set keyCoercion to string or number." },
    ]);
    const result = mergeToolError(error);
    expect(result.code).toBe("invalid");
    expect(result.issues).toEqual(error.issues);
    expect(result.message).toMatch(/The merge spec is invalid/);
    expect(result.message).toMatch(/keys\.0: Join key types differ/);
    expect(result.message).toMatch(/Fix the spec and try again/);
  });

  it("keeps an execution message and hides driver text", () => {
    expect(mergeToolError(new MergeExecutionError("The merge returned more than 1000 rows."))).toEqual({
      code: "failed",
      message: "The merge returned more than 1000 rows.",
      issues: [],
    });
    const hidden = mergeToolError(new Error("password=secret host=db.internal"));
    expect(hidden.code).toBe("failed");
    expect(hidden.message).toMatch(/could not run/);
    expect(hidden.message).not.toMatch(/secret/);
    expect(hidden.message).not.toMatch(/db\.internal/);
  });

  it("keeps a query validation message and a missing data source", () => {
    const query = mergeToolError(new QueryValidationError("Invalid column: id;drop"));
    expect(query.code).toBe("invalid");
    expect(query.message).toBe("Invalid column: id;drop");
    const missing = mergeToolError(new Error("Data source not found"));
    expect(missing.message).toMatch(/list_data_sources/);
    expect(missing.issues[0]?.path).toBe("dataSourceId");
  });
});
