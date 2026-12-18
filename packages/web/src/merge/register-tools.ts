import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { FILTER_OPERATORS } from "@dash/core";
import { datasetUrl as datasetPageUrl } from "../lib/dataset-links.ts";
import { DEDUPE_RULES, JOIN_TYPES, KEY_COERCIONS, VALUE_COERCIONS } from "./contracts.ts";
import { mergeServices } from "./services.ts";
import { createMergeTools, toolErrorText, type MergeTools, type ToolFailure } from "./tools.ts";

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
  keyCoercion: z
    .enum(KEY_COERCIONS)
    .optional()
    .describe("strict, string, or number. Use string or number when the key types differ."),
  guard: z
    .object({
      maxRatio: z.number().positive().max(10_000).optional().describe("The largest fan-out ratio. The default is 1.5."),
    })
    .optional()
    .describe("Optional fan-out limit. Omit it to use 1.5."),
  engine: z
    .enum(["auto", "memory", "duckdb"])
    .optional()
    .describe("auto picks the engine from the row count. memory or duckdb forces one engine."),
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
          dedupe: z.enum(DEDUPE_RULES).optional(),
          keyCoercion: z.enum(KEY_COERCIONS).optional(),
          guard: z.object({ maxRatio: z.number().positive().max(10_000).optional() }).optional(),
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
          dedupe: z.enum(DEDUPE_RULES).optional().describe("all keeps every row. first or last drops duplicate rows."),
        }),
      ]),
    )
    .min(1)
    .max(8),
  engine: z
    .enum(["auto", "memory", "duckdb"])
    .optional()
    .describe("auto picks the engine from the row count. memory or duckdb forces one engine."),
});

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

async function reply(result: { ok: true } | ToolFailure) {
  if (!result.ok) return errorResult(toolErrorText(result));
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
      }),
      datasetUrl: (datasetId) => datasetPageUrl(options.origin, { id: datasetId, workspaceId: options.workspaceId }),
    });

  server.registerTool(
    "describe_sources",
    {
      description: [
        "List Dash data sources, or describe the ones you name.",
        "Omit dataSourceIds to list ids and names.",
        "Pass dataSourceIds to get each schema.",
        "Pass resources to get a sample of rows.",
        "The result has mergeSpecSchema. Write the MergeSpec to match that schema.",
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
    "propose_merge",
    {
      description: [
        "Validate a MergeSpec that you wrote.",
        "Dash returns a plain-language summary, a preview, and quality.",
        "Quality has match percent, unmatched rows, duplicate keys, null keys, and the fan-out ratio.",
        "Send prompt when the user gave you the request text. Dash stores that text with the dataset.",
        "Show the summary, the preview, and the quality to the user.",
        "Do not call run_merge until the user confirms the preview.",
        "When quality.guard.blocked is true, ask the user before you save.",
        "joinType is inner, left, or full.",
        "keys has left and right column names.",
        "columns has output, source (a or b), and column.",
        "Do not set outputSchema. Dash sets it.",
        "When the key types differ, set keyCoercion to string or number.",
        "A version 2 spec has sources and steps.",
        "Use union to stack rows from two or more sources.",
        "Use join steps in order for three or more sources.",
        "Each join step has its own fan-out guard.",
      ].join(" "),
      inputSchema: z.object({
        spec: z.union([mergeSpecSchema, planSpecSchema]),
        name: z.string().max(80).optional().describe("Dataset name. Dash uses the resource names when you omit it."),
        prompt: z.string().max(8_000).optional().describe("The user prompt. Dash stores it with the dataset when you send it."),
      }),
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
        "The response has datasetId, datasetUrl, and quality. Give the link to the user.",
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
