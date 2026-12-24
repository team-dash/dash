import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { WorkspaceAuthContext } from "../http.ts";
import {
  getDependencyMap,
  getSchemaHash,
  inspectSchema,
  refreshViewer,
  validateDependencies,
} from "./tools.ts";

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

export function registerRefreshReadTools(server: McpServer, auth: WorkspaceAuthContext): void {
  const { access } = refreshViewer(auth);

  server.registerTool(
    "inspect_schema",
    {
      description:
        "Read the schema of one data source in this workspace. The result is JSON. An error has ok false, a stable code, and message.",
      inputSchema: z.object({
        dataSourceId: z.string().describe("Id of a data source in this workspace."),
      }),
      outputSchema: z.union([
        z.object({ ok: z.literal(true), schema: z.unknown() }),
        failureSchema,
      ]),
    },
    async ({ dataSourceId }) => reply(await inspectSchema(access, dataSourceId)),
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
    async (input) => reply(await getSchemaHash(auth, input)),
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
    async (input) => reply(await getDependencyMap(auth, input)),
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
    async () => reply(await validateDependencies(auth)),
  );
}
