import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { RefreshAccessError, readRefreshStatus, refreshCallerFromAuth } from "~/server/refresh-access";
import { dataSourceAccess } from "~/server/services/data-sources";

function failure(cause: unknown): Response {
  if (cause instanceof RefreshAccessError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

export const Route = createFileRoute("/api/refresh-jobs/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        try {
          return json({
            status: await readRefreshStatus(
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
              { jobId: params.id },
            ),
          });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
