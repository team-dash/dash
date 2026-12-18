import {
  type AdapterColumn,
  type AdapterResource,
  type AdapterSchema,
  QueryValidationError,
  isReservedIdentifier,
  splitResourceName,
} from "@dash/core";
import { z } from "zod";

type MergeTypeFamily = "string" | "number" | "boolean" | "date" | "unknown";
type ValueCoercion = "string" | "number" | "boolean" | "date";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** A column name or an alias. The name is not reserved. */
export const mergeIdentifierSchema = z
  .string()
  .regex(IDENTIFIER, "Use a letter or underscore, then letters, digits, _, or -.")
  .refine((name) => !isReservedIdentifier(name), "The name is reserved.");

const NUMBER_TYPES = new Set([
  "number",
  "numeric",
  "decimal",
  "int",
  "integer",
  "bigint",
  "smallint",
  "float",
  "double",
  "real",
  "int2",
  "int4",
  "int8",
  "int16",
  "int32",
  "int64",
  "int128",
  "int256",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uint128",
  "uint256",
  "float4",
  "float8",
  "float32",
  "float64",
  "decimal32",
  "decimal64",
  "decimal128",
  "decimal256",
  "money",
]);
const STRING_TYPES = new Set([
  "string",
  "text",
  "varchar",
  "char",
  "character",
  "uuid",
  "objectid",
  "json",
  "jsonb",
  "nvarchar",
  "nchar",
]);
const BOOLEAN_TYPES = new Set(["bool", "boolean"]);

export interface MergeLocateIssue {
  path: string;
  message: string;
  ambiguous?: boolean;
}

/**
 * Drop ClickHouse `Nullable` and `LowCardinality` wrappers, then drop parameters.
 * Other adapters use the same parameter form, such as `varchar(32)`.
 */
function typeBase(type: string): string {
  let current = type.trim().toLowerCase();
  for (let depth = 0; depth < 4; depth += 1) {
    const wrapped = /^(?:nullable|lowcardinality)\((.*)\)$/.exec(current);
    if (!wrapped?.[1]) break;
    current = wrapped[1].trim();
  }
  return current.replace(/\([^()]*\)$/, "").trim();
}

/** Map an adapter type name to a small family. Unknown types stay `unknown`. */
export function columnTypeFamily(type: string): MergeTypeFamily {
  const base = typeBase(type);
  if (
    base.startsWith("timestamp") ||
    base === "time" ||
    base === "date" ||
    base === "date32" ||
    base === "datetime" ||
    base === "datetime64"
  ) {
    return "date";
  }
  if (base.startsWith("character") || base === "double precision") {
    return base === "double precision" ? "number" : "string";
  }
  if (NUMBER_TYPES.has(base)) return "number";
  if (STRING_TYPES.has(base)) return "string";
  if (BOOLEAN_TYPES.has(base)) return "boolean";
  return "unknown";
}

function resourceKey(resource: AdapterResource): string {
  return resource.namespace ? `${resource.namespace}.${resource.name}` : resource.name;
}

/** Find one resource. A short name is valid only when it is unique. */
export function locateMergeResource(
  schema: AdapterSchema,
  resourceName: string,
  path: string,
  label: string,
): { resource: AdapterResource } | { issue: MergeLocateIssue } {
  try {
    splitResourceName(resourceName);
  } catch (error) {
    if (error instanceof QueryValidationError) {
      return { issue: { path, message: error.message } };
    }
    throw error;
  }

  const qualified = schema.resources.filter((resource) => resourceKey(resource) === resourceName);
  if (qualified.length === 1) return { resource: qualified[0]! };
  if (qualified.length > 1) {
    return { issue: { path, message: `Resource \`${resourceName}\` is not unique on ${label}.`, ambiguous: true } };
  }

  const parts = resourceName.split(".");
  if (parts.length >= 2) {
    const name = parts[parts.length - 1]!;
    const namespace = parts[parts.length - 2]!;
    const pair = schema.resources.filter((resource) => resource.name === name && resource.namespace === namespace);
    if (pair.length === 1) return { resource: pair[0]! };
    if (pair.length > 1) {
      return { issue: { path, message: `Resource \`${resourceName}\` is not unique on ${label}.`, ambiguous: true } };
    }
  }

  const byName = schema.resources.filter((resource) => resource.name === resourceName);
  if (byName.length === 1) return { resource: byName[0]! };
  if (byName.length > 1) {
    return {
      issue: {
        path,
        message: `Resource \`${resourceName}\` matches more than one resource on ${label}. Use a qualified name.`,
        ambiguous: true,
      },
    };
  }

  const names = schema.resources.map(resourceKey);
  const shown = names.slice(0, 20).join(", ");
  const suffix = names.length > 20 ? " More resources exist." : "";
  const available = shown ? ` The resources are ${shown}.${suffix}` : " This source has no resources.";
  return { issue: { path, message: `Resource \`${resourceName}\` is not in ${label}.${available}` } };
}

/** Find one column on a resource. Two columns with the same name are ambiguous. */
export function locateMergeColumn(
  resource: AdapterResource,
  columnName: string,
  path: string,
  label: string,
): { column: AdapterColumn } | { issue: MergeLocateIssue } {
  const found = resource.columns.filter((column) => column.name === columnName);
  if (found.length === 1) return { column: found[0]! };
  if (found.length === 0) {
    return { issue: { path, message: `Column \`${columnName}\` is not in ${label}.` } };
  }
  return {
    issue: { path, message: `Column \`${columnName}\` is not unique on ${label}.`, ambiguous: true },
  };
}

/** The output type is the coerce target, or the type family. */
export function mergeOutputType(column: AdapterColumn | undefined, coerce: ValueCoercion | undefined): string {
  if (coerce) return coerce;
  if (!column) return "unknown";
  const family = columnTypeFamily(column.type);
  return family === "unknown" ? column.type.trim() : family;
}
