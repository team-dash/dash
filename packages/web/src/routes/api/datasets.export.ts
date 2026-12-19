import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { publicOrigin } from "~/server/oauth";
import { exportBodySchema, isParseFailure, mergeFailure, parseBody } from "~/merge/http";
import { mergeServices } from "~/merge/services";
import { dataSourceAccess } from "~/server/services/data-sources";

export const Route = createFileRoute("/api/datasets/export")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const parsed = await parseBody(request, exportBodySchema);
        if (isParseFailure(parsed)) return parsed;
        try {
          const result = await mergeServices({
            workspaceId: auth.workspace.id,
            userId: auth.user.id,
            canEdit: auth.workspace.role !== "viewer",
            canManage: auth.workspace.canManage,
            includeUnowned: dataSourceAccess(auth).includeUnowned,
            origin: publicOrigin(request),
          }).exporter.exportDataset(parsed);
          return json({ export: result });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
    },
  },
});
