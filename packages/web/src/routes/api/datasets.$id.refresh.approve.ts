import { createFileRoute } from "@tanstack/react-router";
import { rejectCrossSiteMutation } from "~/server/csrf";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { RefreshAccessError, approveRefreshRecipe, refreshCallerFromAuth } from "~/server/refresh-access";
import { dataSourceAccess } from "~/server/services/data-sources";

function failure(cause: unknown): Response {
  if (cause instanceof RefreshAccessError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/datasets/$id/refresh/approve")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const csrf = rejectCrossSiteMutation(request, auth);
        if (csrf) return csrf;
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return error(400, "The payload is not JSON.", "invalid_body");
        }
        const confirmed =
          Boolean(body && typeof body === "object" && !Array.isArray(body) && (body as { confirmed?: unknown }).confirmed === true);
        try {
          const refresh = await approveRefreshRecipe(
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
            params.id,
            confirmed,
          );
          return json({
            ok: true,
            mode: refresh.mode,
            pause: refresh.pause,
          });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
