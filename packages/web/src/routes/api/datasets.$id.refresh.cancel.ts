import { createFileRoute } from "@tanstack/react-router";
import { rejectCrossSiteMutation } from "~/server/csrf";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { RefreshAccessError, cancelRefresh, refreshCallerFromAuth } from "~/server/refresh-access";
import { dataSourceAccess } from "~/server/services/data-sources";

function failure(cause: unknown): Response {
  if (cause instanceof RefreshAccessError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/$id/refresh/cancel")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const csrf = rejectCrossSiteMutation(request, auth);
        if (csrf) return csrf;
        try {
          const result = await cancelRefresh(
            refreshCallerFromAuth({
              userId: auth.user.id,
              workspaceId: auth.workspace.id,
              role: auth.workspace.role,
              canManage: auth.workspace.canManage,
              via: auth.via,
              scopes: auth.scopes,
              channel: "rest",
              tokenId: auth.tokenId,
              access: dataSourceAccess(auth),
            }),
            { datasetId: params.id },
          );
          return json(result);
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
