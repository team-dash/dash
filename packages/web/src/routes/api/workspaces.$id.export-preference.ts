import { isDataSourceKind, type DataSourceKind } from "@dash/core";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { isResponse, requireUser } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { withWorkspaceSession } from "~/server/workspace-http";
import { ExportPreferenceError, getExportPreference, setExportPreference } from "~/server/services/export-preference";
import { getWorkspace, managedWorkspace, WorkspaceError } from "~/server/services/workspaces";

const bodySchema = z.union([
  z.null(),
  z.object({
    dataSourceId: z.string().min(1).max(80),
    provider: z.string().refine((value): value is DataSourceKind => isDataSourceKind(value)),
    targetName: z.string().min(1).max(140),
  }),
]);

/**
 * The export destination of one workspace. Each member reads it.
 * Only a user who can manage the workspace changes it, and only from a session.
 */
export const Route = createFileRoute("/api/workspaces/$id/export-preference")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) return auth;
        if (auth.via === "token" && auth.workspaceId !== params.id) {
          return error(403, "This token belongs to a different workspace", "forbidden");
        }
        try {
          await getWorkspace(auth.user, params.id);
        } catch (cause) {
          if (cause instanceof WorkspaceError) return error(cause.status, cause.message, "workspace_access");
          throw cause;
        }
        return json({ preference: await getExportPreference(params.id) });
      },
      PUT: ({ request, params }) =>
        withWorkspaceSession(request, async (user) => {
          await managedWorkspace(user, params.id);
          const parsed = bodySchema.safeParse(await readJson(request).catch(() => undefined));
          if (!parsed.success) return error(400, "Invalid export destination", "invalid_body");
          try {
            return json({
              preference: await setExportPreference(params.id, parsed.data, {
                workspaceId: params.id,
                includeUnowned: user.role === "admin" && params.id === `personal:${user.id}`,
              }),
            });
          } catch (cause) {
            if (cause instanceof ExportPreferenceError) return error(400, cause.message, "export_preference");
            throw cause;
          }
        }),
    },
  },
});
