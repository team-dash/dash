import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WorkspaceAuthContext } from "../http.ts";
import {
  getRefreshAudit,
  getRefreshHistory,
  getRefreshStatus,
  listRefreshCharts,
  listRefreshDatasets,
  reportRefreshIssue,
  setRefreshSchedule,
  triggerDatasetRefresh,
  triggerSourceRefresh,
} from "./actions.ts";
import { refreshActor } from "./permissions.ts";
import { DATA_MANAGER_PROMPT_VERSION, dataManagerPromptText } from "./prompt.ts";
import {
  getDependencyMap,
  getRefreshPolicies,
  getSchemaHash,
  inspectSchema,
  refreshViewer,
  updateDatasetRefreshSettings,
  validateDependencies,
} from "./tools.ts";
import { refreshToolGate } from "./permissions.ts";

function reply(result: { ok: true } | { ok: false; code: string; message: string }) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
    ...(result.ok ? {} : { isError: true as const }),
  };
}

const failureSchema = z.object({
  ok: z.literal(false),
  code: z.string(),
  message: z.string(),
});

async function gated(
  auth: WorkspaceAuthContext,
  tool: string,
  run: () => Promise<{ ok: true } | { ok: false; code: string; message: string }>,
) {
  const denied = await refreshToolGate(auth, tool);
  if (denied) return reply(denied);
  return reply(await run());
}

export function registerRefreshReadTools(server: McpServer, auth: WorkspaceAuthContext): void {
  const { access } = refreshViewer(auth);
  const role = refreshActor(auth).refreshRole;

  const inspect = server.registerTool(
    "inspect_schema",
    {
      description:
        "Read the schema of one data source in this workspace. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({
        dataSourceId: z.string().describe("Id of a data source in this workspace."),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), schema: z.unknown() }), failureSchema]),
    },
    async ({ dataSourceId }) => gated(auth, "inspect_schema", () => inspectSchema(access, dataSourceId)),
  );

  server.registerTool(
    "get_schema_hash",
    {
      description:
        "Return the SHA-256 schema hash for one source or one dataset in this workspace. Give dataSourceId or datasetId. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({
        dataSourceId: z.string().optional().describe("Id of a data source in this workspace."),
        datasetId: z.string().optional().describe("Id of a dataset the caller can see."),
      }),
      outputSchema: z.union([
        z.object({
          ok: z.literal(true),
          subjectKind: z.enum(["source", "dataset"]),
          subjectId: z.string(),
          workspaceId: z.string(),
          schemaHash: z.string(),
          previousHash: z.string().nullable(),
          sampleBased: z.boolean(),
          truncated: z.boolean(),
          changed: z.boolean(),
        }),
        failureSchema,
      ]),
    },
    async (input) => gated(auth, "get_schema_hash", () => getSchemaHash(auth, input)),
  );

  server.registerTool(
    "get_dependency_map",
    {
      description:
        "List dependency edges in this workspace. Optional filters are fromKind, fromId, toKind, and toId. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({
        fromKind: z.enum(["source", "dataset", "chart", "dashboard"]).optional(),
        fromId: z.string().optional(),
        toKind: z.enum(["source", "dataset", "chart", "dashboard"]).optional(),
        toId: z.string().optional(),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), edges: z.array(z.unknown()) }), failureSchema]),
    },
    async (input) => gated(auth, "get_dependency_map", () => getDependencyMap(auth, input)),
  );

  server.registerTool(
    "validate_dependencies",
    {
      description:
        "Check that each dependency edge in this workspace still resolves. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({}),
      outputSchema: z.union([
        z.object({ ok: z.literal(true), valid: z.boolean(), issues: z.array(z.unknown()) }),
        failureSchema,
      ]),
    },
    async () => gated(auth, "validate_dependencies", () => validateDependencies(auth)),
  );

  server.registerTool(
    "get_refresh_policies",
    {
      description:
        "Return refresh policy for one dataset or for each dataset that the caller can see in this workspace. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({
        datasetId: z.string().optional().describe("Id of a dataset the caller can see."),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), policies: z.array(z.unknown()) }), failureSchema]),
    },
    async (input) => reply(await getRefreshPolicies(auth, input)),
  );

  server.registerTool(
    "list_datasets",
    {
      description: "List datasets the caller can see, with the auto refresh flag. The result is JSON.",
      inputSchema: z.object({}),
      outputSchema: z.union([z.object({ ok: z.literal(true), datasets: z.array(z.unknown()) }), failureSchema]),
    },
    async () => reply(await listRefreshDatasets(auth)),
  );

  server.registerTool(
    "list_charts",
    {
      description: "List widgets in the caller workspace. The result is JSON.",
      inputSchema: z.object({}),
      outputSchema: z.union([z.object({ ok: z.literal(true), charts: z.array(z.unknown()) }), failureSchema]),
    },
    async () => reply(await listRefreshCharts(auth)),
  );

  server.registerTool(
    "get_refresh_status",
    {
      description: "Return policy, schedule, and the current job for one dataset. The result is JSON.",
      inputSchema: z.object({ datasetId: z.string() }),
      outputSchema: z.union([z.object({ ok: z.literal(true) }), failureSchema]),
    },
    async ({ datasetId }) => reply(await getRefreshStatus(auth, datasetId)),
  );

  server.registerTool(
    "get_refresh_history",
    {
      description: "Return refresh history rows the caller can see. The result is JSON.",
      inputSchema: z.object({ datasetId: z.string().optional() }),
      outputSchema: z.union([z.object({ ok: z.literal(true), history: z.array(z.unknown()) }), failureSchema]),
    },
    async ({ datasetId }) => reply(await getRefreshHistory(auth, datasetId)),
  );

  server.registerTool(
    "get_refresh_audit",
    {
      description: "Return refresh audit rows for this workspace. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({ datasetId: z.string().optional() }),
      outputSchema: z.union([
        z.object({
          ok: z.literal(true),
          audit: z.array(z.unknown()),
          page: z.number().optional(),
          pageSize: z.number().optional(),
          total: z.number().optional(),
        }),
        failureSchema,
      ]),
    },
    async ({ datasetId }) => reply(await getRefreshAudit(auth, { datasetId })),
  );

  server.registerTool(
    "report_refresh_issue",
    {
      description: "Store an audit row for a refresh issue. Do not start a job. The result is JSON.",
      inputSchema: z.object({
        targetKind: z.string().optional(),
        targetId: z.string().optional(),
        message: z.string().optional(),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), recorded: z.boolean() }), failureSchema]),
    },
    async (input) => reply(await reportRefreshIssue(auth, input)),
  );

  const update = server.registerTool(
    "update_dataset_refresh_settings",
    {
      description:
        role === "data_management"
          ? "Set auto refresh on source update for one dataset. The result is JSON."
          : "Unavailable for the Data Analyst role. The call returns role_forbidden.",
      inputSchema: z.object({
        datasetId: z.string(),
        autoRefreshOnSourceUpdate: z.boolean().optional(),
        watermarkColumn: z.string().nullable().optional(),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), policy: z.unknown() }), failureSchema]),
    },
    async (input) => reply(await updateDatasetRefreshSettings(auth, input)),
  );

  const schedule = server.registerTool(
    "set_refresh_schedule",
    {
      description:
        role === "data_management"
          ? "Store a dataset schedule. The interval must be at least 15 minutes. A custom cron field accepts *, */N, one integer, or a comma list of integers. The result is JSON."
          : "Unavailable for the Data Analyst role. The call returns role_forbidden.",
      inputSchema: z.object({
        datasetId: z.string(),
        timezone: z.string().optional(),
        cron: z.string().optional(),
        enabled: z.boolean().optional(),
        kind: z.enum(["every_n_minutes", "hourly", "daily", "weekly", "monthly", "custom", "manual"]).optional(),
        intervalMinutes: z.number().optional(),
        hour: z.number().optional(),
        minute: z.number().optional(),
        weekday: z.number().optional(),
        monthDay: z.number().optional(),
        paused: z.boolean().optional(),
        groupId: z.string().optional(),
      }),
      outputSchema: z.union([z.object({ ok: z.literal(true), schedule: z.unknown() }), failureSchema]),
    },
    async (input) => reply(await setRefreshSchedule(auth, input)),
  );

  const triggerSource = server.registerTool(
    "trigger_source_refresh",
    {
      description:
        role === "data_management"
          ? "Queue refresh for datasets with auto refresh on. The result is JSON."
          : "Unavailable for the Data Analyst role. The call returns role_forbidden.",
      inputSchema: z.object({ dataSourceId: z.string() }),
      outputSchema: z.union([z.object({ ok: z.literal(true) }), failureSchema]),
    },
    async ({ dataSourceId }) => reply(await triggerSourceRefresh(auth, dataSourceId)),
  );

  const triggerDataset = server.registerTool(
    "trigger_dataset_refresh",
    {
      description:
        role === "data_management"
          ? "Queue a manual dataset refresh. The auto flag does not block this call. The result is JSON."
          : "Unavailable for the Data Analyst role. The call returns role_forbidden.",
      inputSchema: z.object({ datasetId: z.string() }),
      outputSchema: z.union([z.object({ ok: z.literal(true), queued: z.boolean(), jobId: z.string() }), failureSchema]),
    },
    async ({ datasetId }) => reply(await triggerDatasetRefresh(auth, datasetId)),
  );

  void inspect;
  void update;
  void schedule;
  void triggerSource;
  void triggerDataset;

  server.registerPrompt(
    "data_manager",
    {
      title: "Data Manager",
      description: `Data Manager prompt version ${DATA_MANAGER_PROMPT_VERSION}.`,
    },
    async () => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: dataManagerPromptText() } }],
    }),
  );
}
