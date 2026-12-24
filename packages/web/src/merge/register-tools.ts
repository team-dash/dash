import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { FILTER_OPERATORS } from "@dash/core";
import { datasetUrl as datasetPageUrl } from "../lib/dataset-links.ts";
import { ENGINE_FIELD_TEXT, GUARD_FIELD_TEXT, KEY_COERCION_TEXT, KEY_NORMALIZE_TEXT } from "@dash/merge";
import { DEDUPE_RULES, JOIN_TYPES, KEY_COERCIONS, VALUE_COERCIONS } from "./contracts.ts";
import { mergeServices } from "./services.ts";
import { createMergeTools, type MergeTools, type ToolFailure } from "./tools.ts";

const mergeSpecSchema = z.object({
  sourceA: z.object({
    dataSourceId: z.string().describe("Id from describe_sources."),
    resource: z.string().describe("Table, view, or collection from that source schema."),
  }),
  sourceB: z.object({
    dataSourceId: z.string(),
    resource: z.string(),
  }),
  joinType: z.enum(JOIN_TYPES).describe("inner keeps matches. left keeps every row from source A. full keeps every row from both sources."),
  keys: z
    .array(z.object({ left: z.string(), right: z.string() }))
    .min(1)
    .max(8)
    .describe("Column pairs. left is on source A. right is on source B."),
  columns: z
    .array(
      z.object({
        output: z.string().describe("Unique name in the merged row."),
        source: z.enum(["a", "b"]),
        column: z.string(),
        coerce: z.enum(VALUE_COERCIONS).optional(),
      }),
    )
    .min(1)
    .max(64),
  filters: z
    .array(
      z.object({
        source: z.enum(["a", "b"]),
        column: z.string(),
        op: z.enum(FILTER_OPERATORS),
        value: z.unknown(),
      }),
    )
    .max(32)
    .optional(),
  dedupe: z.enum(DEDUPE_RULES).optional().describe("all, first, or last. The default is all."),
  keyCoercion: z.enum(KEY_COERCIONS).optional().describe(KEY_COERCION_TEXT),
  keyNormalize: z
    .object({
      trim: z.boolean().optional().describe("Remove space at the start and the end of each key."),
      lower: z.boolean().optional().describe("Compare the key in lower case."),
    })
    .optional()
    .describe(KEY_NORMALIZE_TEXT),
  guard: z
    .object({
      maxRatio: z.number().positive().max(10_000).optional().describe("The largest fan-out ratio. The default is 1.5."),
    })
    .optional()
    .describe(GUARD_FIELD_TEXT),
  engine: z.enum(["auto", "memory", "duckdb"]).optional().describe(ENGINE_FIELD_TEXT),
});

const planColumn = z.object({
  output: z.string().describe("Unique name in the step output."),
  from: z.string().describe("Source alias or an earlier step name."),
  column: z.string(),
  coerce: z.enum(VALUE_COERCIONS).optional(),
});

const planSpecSchema = z.object({
  version: z.literal(2).describe("Use 2 for a union or for three or more sources."),
  sources: z
    .array(
      z.object({
        alias: z.string().describe("Short name later steps use."),
        dataSourceId: z.string().describe("Id from describe_sources."),
        resource: z.string(),
      }),
    )
    .min(2)
    .max(8),
  steps: z
    .array(
      z.union([
        z.object({
          op: z.literal("join"),
          as: z.string().optional().describe("Name later steps use. The last step can omit it."),
          left: z.string(),
          right: z.string(),
          joinType: z.enum(JOIN_TYPES),
          keys: z.array(z.object({ left: z.string(), right: z.string() })).min(1).max(8),
          columns: z.array(planColumn).min(1).max(64),
          filters: z
            .array(
              z.object({
                from: z.string(),
                column: z.string(),
                op: z.enum(FILTER_OPERATORS),
                value: z.unknown(),
              }),
            )
            .max(32)
            .optional(),
          dedupe: z.enum(DEDUPE_RULES).optional().describe("all keeps every right row. first keeps the first. last keeps the last."),
          keyCoercion: z.enum(KEY_COERCIONS).optional().describe(KEY_COERCION_TEXT),
          keyNormalize: z
            .object({
              trim: z.boolean().optional(),
              lower: z.boolean().optional(),
            })
            .optional()
            .describe(KEY_NORMALIZE_TEXT),
          guard: z
            .object({ maxRatio: z.number().positive().max(10_000).optional() })
            .optional()
            .describe(GUARD_FIELD_TEXT),
        }),
        z.object({
          op: z.literal("union"),
          as: z.string().optional(),
          inputs: z.array(z.string()).min(2).max(8).describe("Source aliases or earlier step names, in stack order."),
          mapping: z
            .array(
              z.object({
                output: z.string(),
                from: z.array(z.object({ input: z.string(), column: z.string() })).min(1),
                coerce: z.enum(VALUE_COERCIONS).optional(),
              }),
            )
            .optional()
            .describe("Omit this to align columns by name."),
          provenance: z
            .union([z.string(), z.literal(false)])
            .optional()
            .describe("Column for the input name. The default is _source. false omits it."),
          dedupe: z.enum(DEDUPE_RULES).optional().describe("all keeps every row. first keeps the first copy. last keeps the last copy."),
        }),
      ]),
    )
    .min(1)
    .max(8),
  engine: z.enum(["auto", "memory", "duckdb"]).optional().describe(ENGINE_FIELD_TEXT),
});

const qualitySideSchema = z.looseObject({
  rows: z.number(),
  matchedRows: z.number(),
  matchPercent: z.number().nullable().describe("Null when that side has no rows."),
  unmatchedRows: z.number(),
  unmatchedKeys: z.array(z.string()).describe("A short sample. A null key is not in this list."),
  distinctKeys: z.number(),
  duplicateKeys: z.number().describe("Keys that occur on more than one row."),
  nullKeys: z.number().describe("A null key does not match a null key."),
  emptyKeys: z.number().describe("Rows whose key text is blank."),
});

const qualitySchema = z
  .looseObject({
    left: qualitySideSchema,
    right: qualitySideSchema,
    fanOut: z.number().nullable().describe("Output rows divided by left rows."),
    maxMatchesPerKey: z.number(),
    outputRows: z.number(),
    leftRows: z.number(),
    guard: z.looseObject({
      blocked: z.boolean().describe("True when the save must wait for the user."),
      maxRatio: z.number().describe("The fan-out limit. The default is 1.5."),
      fanOut: z.number().nullable(),
      manyToMany: z.boolean().describe("True when one key matches many rows on both sides."),
      reasons: z.array(z.string()),
    }),
    steps: z
      .array(
        z.looseObject({
          name: z.string(),
          op: z.enum(["join", "union"]),
          union: z
            .looseObject({
              outputRows: z.number(),
              droppedRows: z.number(),
              inputs: z.array(z.looseObject({ name: z.string(), rows: z.number() })),
            })
            .optional(),
        }),
      )
      .optional()
      .describe("One report for each step. A two-source spec omits this."),
  })
  .describe("Match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio.");

const proposeOutputSchema = z.looseObject({
  ok: z.literal(true),
  proposalId: z.string(),
  name: z.string(),
  summary: z.array(z.string()),
  preview: z.looseObject({
    columns: z.array(z.looseObject({ name: z.string(), type: z.string(), nullable: z.boolean() })),
    rows: z.array(z.looseObject({})),
    rowCount: z.number(),
    truncated: z.boolean().describe("True when the row count reached the output cap. The default cap is 100000."),
    outputLimit: z.number().describe("The output cap for this run. The default is 100000."),
  }),
  quality: qualitySchema,
  spec: z
    .looseObject({
      keyCoercion: z.enum(KEY_COERCIONS).optional(),
      keyNormalize: z.object({ trim: z.boolean().optional(), lower: z.boolean().optional() }).optional(),
      engine: z.enum(["auto", "memory", "duckdb"]).optional(),
      joinType: z.enum(JOIN_TYPES).optional(),
      version: z.literal(2).optional(),
      guard: z.looseObject({ maxRatio: z.number().optional() }).optional(),
      steps: z.array(z.looseObject({ op: z.enum(["join", "union"]) })).optional(),
    })
    .describe("The checked spec. It keeps keyCoercion, keyNormalize, guard, engine, and each step."),
  engine: z.enum(["memory", "duckdb"]).describe("The engine that produced the rows."),
  engineFallback: z.boolean().describe("True when DuckDB did not load and Dash used the in-memory engine."),
  next: z.string(),
});

const suggestOutputSchema = z
  .looseObject({
    ok: z.literal(true),
    suggestions: z.array(
      z.looseObject({
        left: z.string(),
        right: z.string(),
        score: z.number().describe("A rank score from 0 to 1. A higher score is a better key."),
        rank: z.number().describe("1 is the best key."),
        keyCoercion: z.enum(KEY_COERCIONS).describe("Use this value on the join."),
        nameScore: z.number(),
        typeScore: z.number(),
        uniqueness: z.number().describe("Distinct sampled keys divided by non-null keys."),
        overlap: z.number().describe("Shared sampled keys divided by the smaller set."),
        reasons: z.array(z.string()),
      }),
    ),
    sampleRows: z.looseObject({
      left: z.number(),
      right: z.number(),
    }),
  })
  .describe("Ranked join keys. An error is JSON with ok false, a stable code, and message.");

const runOutputSchema = z.looseObject({
  ok: z.literal(true),
  datasetId: z.string(),
  name: z.string(),
  rowCount: z.number(),
  truncated: z.boolean().describe("True when the row count reached the output cap. The default cap is 100000."),
  outputLimit: z.number().describe("The output cap for this run. The default is 100000."),
  datasetUrl: z.string(),
  quality: qualitySchema,
  engine: z.enum(["memory", "duckdb"]).describe("The engine that produced the rows."),
  engineFallback: z.boolean().describe("True when DuckDB did not load and Dash used the in-memory engine."),
});

function jsonBody(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function textResult(value: unknown) {
  const body = jsonBody(value);
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }],
    structuredContent: body,
  };
}

function errorResult(failure: ToolFailure) {
  const body = jsonBody(failure);
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body) }],
    structuredContent: body,
    isError: true,
  };
}

async function reply(result: { ok: true } | ToolFailure) {
  if (!result.ok) return errorResult(result);
  return textResult(result);
}

/**
 * Register the merge tools on the MCP server.
 * The model lists sources, writes a MergeSpec, and confirms with the user before Dash runs it.
 */
export function registerMergeTools(
  server: McpServer,
  options: {
    canWrite: boolean;
    origin: string;
    workspaceId: string;
    userId: string;
    /** True when the user manages the workspace. A manager sees each dataset of the workspace. */
    canManage?: boolean;
    /** True only for an admin browser session in that admin personal workspace. */
    includeUnowned?: boolean;
    tools?: MergeTools;
  },
): void {
  const tools =
    options.tools ??
    createMergeTools({
      ...mergeServices({
        workspaceId: options.workspaceId,
        userId: options.userId,
        origin: options.origin,
        canEdit: options.canWrite,
        canManage: options.canManage === true,
        includeUnowned: options.includeUnowned === true,
      }),
      datasetUrl: (datasetId) => datasetPageUrl(options.origin, { id: datasetId, workspaceId: options.workspaceId }),
    });

  server.registerTool(
    "describe_sources",
    {
      description: [
        "List Dash data sources in the current workspace, or describe the ones you name.",
        "Omit dataSourceIds to list ids and names.",
        "Pass dataSourceIds to get each schema.",
        "Pass resources to get a sample of rows.",
        "The result has mergeSpecSchema. Write the MergeSpec to match that schema.",
        "The schema accepts a two-source join or a version 2 plan with union and join steps.",
        "Set engine to auto, memory, or duckdb. auto uses DuckDB above 10000 input rows.",
        "Set keyCoercion when the key types differ. Set guard.maxRatio to change the fan-out limit.",
        "Call suggest_join_keys to rank join keys. Set keyNormalize to trim a key or to compare it in lower case.",
        "Do not invent a column or a resource.",
      ].join(" "),
      inputSchema: z.object({
        dataSourceIds: z.array(z.string()).max(10).optional(),
        resources: z
          .array(z.object({ dataSourceId: z.string(), resource: z.string() }))
          .max(10)
          .optional()
          .describe("Resources to sample. Use names from the schema."),
      }),
    },
    async (input) => reply(await tools.describeSources(input)),
  );

  server.registerTool(
    "suggest_join_keys",
    {
      description: [
        "Rank likely join keys for two resources you already described.",
        "Dash uses the schema and a sample of rows. It does not write to the source.",
        "Each suggestion has left, right, score, rank, and keyCoercion.",
        "score is from 0 to 1. Rank 1 is the best key.",
        "The score uses the column names, the type families, and the sampled values.",
        "Same type families use strict. Text and a number use number, so 1.0 matches 1.",
        "Put keyCoercion on the join. Set keyNormalize when the key text needs trim or lower case.",
        "keyNormalize example: {\"trim\":true,\"lower\":true}. Dash applies trim, then lower.",
        "An error is JSON with ok false, a stable code, and message.",
        "Codes include invalid_request, source_not_found, resource_not_found, and ambiguous_spec.",
        "Example: {\"left\":{\"dataSourceId\":\"pg\",\"resource\":\"customers\"},\"right\":{\"dataSourceId\":\"bq\",\"resource\":\"orders\"}}.",
      ].join(" "),
      inputSchema: z.object({
        left: z.object({
          dataSourceId: z.string().describe("Id from describe_sources."),
          resource: z.string().describe("Table, view, or collection from that source."),
        }),
        right: z.object({
          dataSourceId: z.string().describe("Id from describe_sources."),
          resource: z.string().describe("Table, view, or collection from that source."),
        }),
      }),
      outputSchema: suggestOutputSchema,
    },
    async (input) => reply(await tools.suggestJoinKeys(input)),
  );

  server.registerTool(
    "propose_merge",
    {
      description: [
        "Validate a MergeSpec that you wrote.",
        "Dash returns summary, preview, quality, engine, and engineFallback as JSON.",
        "Quality has match percent, unmatched rows, duplicate keys, null keys, empty keys, and the fan-out ratio.",
        "quality.guard.blocked is true when the fan-out ratio is above the limit or one key matches many rows on both sides.",
        "preview.truncated is true when the row count reaches the output cap. The default cap is 100000.",
        "engine is memory or duckdb. engineFallback is true when DuckDB did not load.",
        "Send prompt when the user gave you the request text. Dash stores that text with the dataset.",
        "Show the summary, the preview, and the quality to the user.",
        "Do not call run_merge until the user confirms the preview.",
        "When quality.guard.blocked is true, ask the user before you save.",
        "A two-source join example is {\"sourceA\":{\"dataSourceId\":\"pg\",\"resource\":\"customers\"},\"sourceB\":{\"dataSourceId\":\"bq\",\"resource\":\"orders\"},\"joinType\":\"inner\",\"keys\":[{\"left\":\"id\",\"right\":\"id\"}],\"columns\":[{\"output\":\"id\",\"source\":\"a\",\"column\":\"id\"}],\"keyCoercion\":\"strict\",\"keyNormalize\":{\"trim\":true,\"lower\":true}}.",
        "A union of three sources is {\"version\":2,\"sources\":[{\"alias\":\"a\",\"dataSourceId\":\"pg\",\"resource\":\"customers\"},{\"alias\":\"b\",\"dataSourceId\":\"bq\",\"resource\":\"orders\"},{\"alias\":\"c\",\"dataSourceId\":\"my\",\"resource\":\"tickets\"}],\"steps\":[{\"op\":\"union\",\"inputs\":[\"a\",\"b\",\"c\"]}]}.",
        "Force DuckDB with \"engine\":\"duckdb\" on the spec. Force memory with \"engine\":\"memory\".",
        "Do not set outputSchema. Dash sets it.",
        "An error is JSON with ok false, a stable code, and message. Codes include invalid_spec, ambiguous_spec, source_not_found, and fan_out_guard.",
      ].join(" "),
      inputSchema: z.object({
        spec: z.union([mergeSpecSchema, planSpecSchema]).describe("A two-source join or a version 2 plan."),
        name: z.string().max(80).optional().describe("Dataset name. Dash uses the resource names when you omit it."),
        prompt: z.string().max(8_000).optional().describe("The user prompt. Dash stores it with the dataset when you send it."),
      }),
      outputSchema: proposeOutputSchema,
    },
    async (input) => reply(await tools.proposeMerge(input)),
  );

  if (!options.canWrite) return;

  server.registerTool(
    "run_merge",
    {
      description: [
        "Import a proposed merge into the Datasets tab after the user confirms it.",
        "Pass the proposalId from propose_merge.",
        "Set confirmed to true only after the user confirms the preview.",
        "Dash refuses the call when confirmed is not true.",
        "Dash does not replace a dataset that already has the same name.",
        "Ask the user, then set overwrite to true only after the user agrees.",
        "Dash does not save a merge when the fan-out guard blocks it.",
        "Set acknowledgeGuard to true only after the user agrees.",
        "The response JSON has datasetId, datasetUrl, quality, truncated, outputLimit, engine, and engineFallback.",
        "Give the link to the user.",
        "An error is JSON with ok false, a stable code, and message.",
        "Codes include confirmation_required, proposal_not_found, overwrite_required, fan_out_guard, and merge_failed.",
      ].join(" "),
      inputSchema: z.object({
        proposalId: z.string(),
        confirmed: z.boolean().describe("True only after the user confirms the preview."),
        overwrite: z.boolean().optional().describe("True only after the user agrees to replace a dataset with the same name."),
        acknowledgeGuard: z
          .boolean()
          .optional()
          .describe("True only after the user agrees to a fan-out warning."),
      }),
      outputSchema: runOutputSchema,
    },
    async (input) => reply(await tools.runMerge(input)),
  );

  server.registerTool(
    "export_dataset",
    {
      description: [
        "Export a dataset to the preferred provider of the workspace.",
        "Omit providerId to use that provider.",
        "Pass providerId only when the user asks for a different provider.",
        "Pass the datasetId from run_merge.",
      ].join(" "),
      inputSchema: z.object({
        datasetId: z.string(),
        providerId: z.string().optional().describe("Override the preferred provider. Omit it to use the preference."),
        providerLabel: z.string().optional().describe("Display name for providerId."),
      }),
    },
    async (input) => reply(await tools.exportDataset(input)),
  );
}
