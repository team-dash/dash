import type { AdapterSchema } from "@dash/core";
import { MergeSpecError } from "./errors.ts";
import {
  MAX_MERGE_PROMPT_CHARS,
  type MergeSchemaPair,
  type MergeSourceRef,
  type MergeSpec,
  assertMergeResources,
  mergeDraftSchema,
  validateMergeSpec,
} from "./spec.ts";

export interface LlmRequest {
  system: string;
  user: string;
  /** JSON Schema for the merge draft. The client can pass it to the model. */
  jsonSchema: unknown;
}

export interface LlmResponse {
  /** Model text. The generator parses this text as JSON. */
  text: string;
}

/** Model caller. Tests pass a fake. The package does not call a network. */
export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResponse>;
}

export interface GenerateMergeSpecInput {
  prompt: string;
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  schemaA: AdapterSchema;
  schemaB: AdapterSchema;
  llm: LlmClient;
}

const SYSTEM_PROMPT = [
  "You write one merge spec for two Dash data sources.",
  "Return one JSON object and no other text.",
  "The object has joinType, keys, and columns.",
  "joinType is inner, left, or full.",
  "A left join keeps each row from source A.",
  "A full join keeps each row from both sources.",
  "keys is a list of left and right column names.",
  "columns is a list of output, source, and column.",
  "source is a or b.",
  "Each output name is unique.",
  "When a column name is in both sources, give each output a different name.",
  "filters, dedupe, and keyCoercion are optional.",
  "dedupe is all, first, or last.",
  "keyCoercion is strict, string, or number.",
  "When the join key types differ, set keyCoercion to string or number.",
  "Do not invent a column.",
  "Do not return a list.",
  "Do not add a field that this list does not name.",
].join("\n");

/** JSON Schema for the draft the model returns. */
export const MERGE_DRAFT_JSON_SCHEMA: unknown = mergeDraftSchema.toJSONSchema();

const DRAFT_KEYS = new Set(["joinType", "keys", "columns", "filters", "dedupe", "keyCoercion"]);
const AMBIGUOUS_KEYS = new Set(["alternatives", "options", "candidates"]);

function schemaBrief(schema: AdapterSchema): unknown {
  return {
    kind: schema.kind,
    truncated: schema.truncated === true,
    resources: schema.resources.map((resource) => ({
      name: resource.name,
      ...(resource.namespace ? { namespace: resource.namespace } : {}),
      kind: resource.kind,
      columns: resource.columns.map((column) => ({
        name: column.name,
        type: column.type,
        nullable: column.nullable,
      })),
    })),
  };
}

function userMessage(input: GenerateMergeSpecInput): string {
  const lines = [
    "Merge these two sources.",
    "Use columns from the named resource only.",
    "",
    "User prompt:",
    input.prompt.trim(),
    "",
    "Source A:",
    `id: ${input.sourceA.dataSourceId}`,
    `resource: ${input.sourceA.resource}`,
    "schema:",
    JSON.stringify(schemaBrief(input.schemaA)),
  ];
  if (input.schemaA.truncated) {
    lines.push("The schema does not list every resource.");
  }
  lines.push(
    "",
    "Source B:",
    `id: ${input.sourceB.dataSourceId}`,
    `resource: ${input.sourceB.resource}`,
    "schema:",
    JSON.stringify(schemaBrief(input.schemaB)),
  );
  if (input.schemaB.truncated) {
    lines.push("The schema does not list every resource.");
  }
  return lines.join("\n");
}

function stripFence(text: string): string {
  const match = text.match(/^```(?:json)?[ \t]*\r?\n?([\s\S]*?)\r?\n?```$/i);
  return match?.[1]?.trim() ?? text;
}

/** End index of one JSON value. A string can contain a brace. */
function jsonValueEnd(text: string, start: number): number {
  const opener = text[start];
  if (opener !== "{" && opener !== "[") return -1;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (char === "\\") {
        escape = true;
        continue;
      }
      if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{" || char === "[") depth += 1;
    if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function malformed(): never {
  throw new MergeSpecError("malformed", "The model returned malformed JSON.", []);
}

function parseModelPayload(text: string): unknown {
  const trimmed = stripFence(text.trim());
  if (!trimmed) malformed();
  try {
    return JSON.parse(trimmed);
  } catch {
    // The text may have one JSON value plus extra words.
  }
  const start = trimmed.search(/[[{]/);
  if (start < 0) malformed();
  const end = jsonValueEnd(trimmed, start);
  if (end < 0) malformed();
  let value: unknown;
  try {
    value = JSON.parse(trimmed.slice(start, end));
  } catch {
    malformed();
  }
  const rest = `${trimmed.slice(0, start)}${trimmed.slice(end)}`.trim();
  if (rest.length > 0) {
    throw new MergeSpecError("ambiguous", "The model returned text around the JSON object.", []);
  }
  return value;
}

function asDraftRecord(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) {
    throw new MergeSpecError("ambiguous", "The model returned a list. Return one merge spec.", []);
  }
  if (value === null || typeof value !== "object") {
    throw new MergeSpecError("malformed", "The model returned JSON that is not an object.", []);
  }
  const record = value as Record<string, unknown>;
  for (const key of AMBIGUOUS_KEYS) {
    if (key in record) {
      throw new MergeSpecError("ambiguous", "The model returned more than one merge spec.", []);
    }
  }
  const issues = Object.keys(record)
    .filter((key) => !DRAFT_KEYS.has(key))
    .map((key) => ({
      path: key,
      message: `The field \`${key}\` is not part of a merge spec.`,
    }));
  if (issues.length > 0) {
    throw new MergeSpecError("invalid", issues.map((issue) => issue.message).join(" "), issues);
  }
  return record;
}

/**
 * Build a merge spec from a prompt and two schemas.
 * The model reply must be one JSON object. Invalid, malformed, and ambiguous replies throw `MergeSpecError`.
 */
export async function generateMergeSpec(input: GenerateMergeSpecInput): Promise<MergeSpec> {
  const prompt = input.prompt;
  if (prompt.trim().length === 0) {
    throw new MergeSpecError("invalid", "The prompt is empty.", [{ path: "prompt", message: "The prompt is empty." }]);
  }
  if (prompt.length > MAX_MERGE_PROMPT_CHARS) {
    throw new MergeSpecError("invalid", `The prompt has more than ${MAX_MERGE_PROMPT_CHARS} characters.`, [
      { path: "prompt", message: `The prompt has more than ${MAX_MERGE_PROMPT_CHARS} characters.` },
    ]);
  }

  const schemas: MergeSchemaPair = { a: input.schemaA, b: input.schemaB };
  assertMergeResources(input.sourceA, input.sourceB, schemas);

  const response = await input.llm.complete({
    system: SYSTEM_PROMPT,
    user: userMessage(input),
    jsonSchema: MERGE_DRAFT_JSON_SCHEMA,
  });
  const record = asDraftRecord(parseModelPayload(response.text));
  const draft = mergeDraftSchema.safeParse(record);
  if (!draft.success) {
    const issues = draft.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    }));
    throw new MergeSpecError("invalid", issues.map((issue) => issue.message).join(" "), issues);
  }

  return validateMergeSpec(
    {
      sourceA: input.sourceA,
      sourceB: input.sourceB,
      ...draft.data,
    },
    schemas,
  );
}
