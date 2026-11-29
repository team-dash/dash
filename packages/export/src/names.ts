import { assertIdentifier } from "@dash/core";
import type { ExportTarget } from "@dash/core";
import { ExportSchemaError } from "./errors.ts";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_IDENTIFIER = 63;

/** Turn a dataset name into a destination identifier. */
export function sanitizeIdentifier(value: string): string {
  let out = "";
  for (const char of value.trim().toLowerCase()) {
    out += /[a-z0-9]/.test(char) ? char : "_";
  }
  out = out.replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  if (!out) {
    out = "dataset";
  }
  if (/^[0-9]/.test(out)) {
    out = `t_${out}`;
  }
  if (out.length > MAX_IDENTIFIER) {
    out = out.slice(0, MAX_IDENTIFIER).replace(/_+$/g, "") || "dataset";
  }
  return out;
}

/**
 * Accept a naming pattern. `{name}` may appear once.
 * A fixed identifier is also valid. One schema prefix is allowed.
 */
export function assertTargetPattern(pattern: string): string {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 140) {
    throw new ExportSchemaError("Enter a target name.");
  }
  const marks = trimmed.match(/\{name\}/g) ?? [];
  if (marks.length > 1) {
    throw new ExportSchemaError("Use {name} only once in the target name.");
  }
  if (trimmed.includes("{") || trimmed.includes("}")) {
    if (marks.length !== 1) {
      throw new ExportSchemaError("The target name can only contain {name}.");
    }
  }
  const concrete = trimmed.replace("{name}", "dataset");
  const parts = concrete.split(".");
  if (parts.length > 2) {
    throw new ExportSchemaError("The target name can include one schema.");
  }
  for (const part of parts) {
    if (!IDENTIFIER.test(part) || part.length > MAX_IDENTIFIER) {
      throw new ExportSchemaError("The target name has an invalid identifier.");
    }
  }
  return trimmed;
}

/** Apply a naming pattern to a dataset name. */
export function resolveTargetName(pattern: string, datasetName: string): ExportTarget {
  const safe = assertTargetPattern(pattern);
  const token = sanitizeIdentifier(datasetName);
  const concrete = safe.replace("{name}", token);
  const parts = concrete.split(".");
  if (parts.length === 2) {
    const namespace = assertIdentifier(fit(parts[0] ?? ""), "schema");
    const name = assertIdentifier(fit(parts[1] ?? ""), "table");
    return { namespace, name };
  }
  return { name: assertIdentifier(fit(parts[0] ?? ""), "table") };
}

export function targetLabel(target: ExportTarget): string {
  return target.namespace ? `${target.namespace}.${target.name}` : target.name;
}

function fit(value: string): string {
  if (value.length <= MAX_IDENTIFIER) {
    return value;
  }
  return value.slice(0, MAX_IDENTIFIER).replace(/_+$/g, "") || "dataset";
}
