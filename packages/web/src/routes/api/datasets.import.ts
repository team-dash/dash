import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { publicOrigin } from "~/server/oauth";
import { dataSourceAccess } from "~/server/services/data-sources";
import { DatasetError, importMergedDataset } from "~/server/services/datasets";

function failure(cause: unknown): Response {
  if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        let payload: unknown;
        try {
          payload = await request.json();
        } catch {
          return error(400, "The import payload is not JSON.", "invalid_body");
        }
        try {
          const summary = await importMergedDataset({
            workspaceId: auth.workspace.id,
            createdBy: auth.user.id,
            origin: publicOrigin(request),
            payload,
            access: dataSourceAccess(auth),
          });
          return json({ summary }, { status: 201 });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
