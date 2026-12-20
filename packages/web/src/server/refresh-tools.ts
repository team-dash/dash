import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ApiTokenScope } from "@dash/core";
import {
  RefreshAccessError,
  approveRefreshRecipe,
  cancelRefresh,
  readRefreshStatus,
  refreshCallerFromAuth,
  requestRefresh,
  type RefreshCaller,
} from "./refresh-access.ts";
import type { DataSourceAccess } from "./services/data-sources.ts";

const failureSchema = z.object({
  ok: z.literal(false),
  code: z.string().describe("Stable error code."),
  message: z.string().describe("What the caller can do next."),
});

const statusSchema = z.object({
  ok: z.literal(true),
  datasetId: z.string(),
  mode: z.enum(["approved", "static"]),
  pause: z.enum(["static", "source_change", "audience_change", "sensitive", "grant"]).nullable(),
  publicationActive: z.boolean(),
  job: z
    .object({
      id: z.string(),
      status: z.enum(["queued", "running", "cancelled", "blocked"]),
    })
    .nullable(),
});

const refreshSchema = z.object({
  ok: z.literal(true),
  datasetId: z.string(),
});

const cancelSchema = z.object({
  ok: z.literal(true),
  datasetId: z.string(),
  jobId: z.string(),
  status: z.literal("cancelled"),
});

const approveSchema = z.object({
  ok: z.literal(true),
  mode: z.enum(["approved", "static"]),
  pause: z.enum(["static", "source_change", "audience_change", "sensitive", "grant"]).nullable(),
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

function errorResult(code: string, message: string) {
  const body = { ok: false as const, code, message };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body) }],
    structuredContent: body,
    isError: true as const,
  };
}

async function reply(run: () => Promise<unknown>) {
  try {
    return textResult(await run());
  } catch (cause) {
    if (cause instanceof RefreshAccessError) return errorResult(cause.code, cause.message);
    throw cause;
  }
}

export function registerRefreshTools(
  server: McpServer,
  options: {
    canWrite: boolean;
    workspaceId: string;
    userId: string;
    canManage: boolean;
    role: string;
    scopes: readonly ApiTokenScope[];
    via: "session" | "token";
    tokenId?: string;
    access: DataSourceAccess;
  },
): void {
  if (!options.canWrite) return;

  const caller = (): RefreshCaller =>
    refreshCallerFromAuth({
      userId: options.userId,
      workspaceId: options.workspaceId,
      role: options.role,
      canManage: options.canManage,
      via: options.via,
      scopes: options.scopes,
      channel: "mcp",
      tokenId: options.tokenId,
      access: options.access,
    });

  server.registerTool(
    "refresh_dataset",
    {
      description: [
        "Request a refresh of a saved dataset.",
        "The caller must use the owner workspace, the write scope, and creator or manager rights.",
        "Dash authorizes the recipe first. Refresh stays off until a later release.",
        "An imported or legacy spec stays static until a preview and approve_refresh_recipe.",
        "A source change or an audience change pauses the recipe until a new approval.",
        "The result is JSON. An error has ok false, a stable code, and message.",
        "Codes include not_found, forbidden, refresh_scope, refresh_approval_required, refresh_reapproval_required, refresh_sensitive, refresh_disabled, and refresh_paused.",
        'Example: {"datasetId":"ds_123"}.',
      ].join(" "),
      inputSchema: z.object({
        datasetId: z.string().describe("Id of a dataset in the owner workspace."),
      }),
      outputSchema: z.union([refreshSchema, failureSchema]),
    },
    async ({ datasetId }) =>
      reply(async () => {
        await requestRefresh(caller(), datasetId);
        return { ok: true as const, datasetId };
      }),
  );

  server.registerTool(
    "get_refresh_status",
    {
      description: [
        "Read detailed refresh status for a dataset or a job.",
        "Give datasetId or jobId.",
        "A missing id and an inaccessible id return the same not_found error.",
        "The result is JSON with mode, pause, publicationActive, and job.",
        "An error has ok false, a stable code, and message.",
        "Codes include not_found, forbidden, refresh_scope, and invalid_body.",
        'Example: {"datasetId":"ds_123"}.',
      ].join(" "),
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Dataset id. Omit it when you give jobId."),
        jobId: z.string().optional().describe("Job id. Omit it when you give datasetId."),
      }),
      outputSchema: z.union([statusSchema, failureSchema]),
    },
    async (input) =>
      reply(async () => {
        const status = await readRefreshStatus(caller(), input);
        return { ok: true as const, ...status };
      }),
  );

  server.registerTool(
    "cancel_refresh",
    {
      description: [
        "Cancel a refresh job.",
        "Give datasetId or jobId.",
        "A missing id and an inaccessible id return the same not_found error.",
        "The result is JSON. An error has ok false, a stable code, and message.",
        "Codes include not_found, forbidden, refresh_scope, and invalid_body.",
        'Example: {"jobId":"job_123"}.',
      ].join(" "),
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Dataset id. Omit it when you give jobId."),
        jobId: z.string().optional().describe("Job id. Omit it when you give datasetId."),
      }),
      outputSchema: z.union([cancelSchema, failureSchema]),
    },
    async (input) =>
      reply(async () => {
        const result = await cancelRefresh(caller(), input);
        return { ok: true as const, ...result };
      }),
  );

  server.registerTool(
    "approve_refresh_recipe",
    {
      description: [
        "Approve a server-validated recipe after a preview.",
        "Set confirmed to true only after the user confirms the preview.",
        "Use this for an imported spec, a legacy spec, or a recipe that paused after a source or audience change.",
        "The result is JSON. An error has ok false, a stable code, and message.",
        "Codes include confirmation_required, not_found, forbidden, refresh_scope, and invalid_spec.",
        'Example: {"datasetId":"ds_123","confirmed":true}.',
      ].join(" "),
      inputSchema: z.object({
        datasetId: z.string().describe("Id of a dataset in the owner workspace."),
        confirmed: z.boolean().describe("True only after the user confirms the preview."),
      }),
      outputSchema: z.union([approveSchema, failureSchema]),
    },
    async ({ datasetId, confirmed }) =>
      reply(async () => {
        const refresh = await approveRefreshRecipe(caller(), datasetId, confirmed);
        return { ok: true as const, mode: refresh.mode, pause: refresh.pause };
      }),
  );
}
