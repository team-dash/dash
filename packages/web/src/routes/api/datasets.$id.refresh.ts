import { createFileRoute } from "@tanstack/react-router";
import { rejectCrossSiteMutation } from "~/server/csrf";
import { isResponse, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import {
  RefreshAccessError,
  readRefreshStatus,
  refreshCallerFromAuth,
  requestRefresh,
} from "~/server/refresh-access";
import { dataSourceAccess } from "~/server/services/data-sources";

function failure(cause: unknown): Response {
  if (cause instanceof RefreshAccessError) return error(cause.status, cause.message, cause.code);
  throw cause;
}

function callerOf(auth: Awaited<ReturnType<typeof requireWorkspace>> & object) {
  if (auth instanceof Response) throw new Error("auth");
  return refreshCallerFromAuth({
    userId: auth.user.id,
    workspaceId: auth.workspace.id,
    role: auth.workspace.role,
    canManage: auth.workspace.canManage,
    via: auth.via,
    scopes: auth.scopes,
    channel: "rest",
    tokenId: auth.tokenId,
    access: dataSourceAccess(auth),
  });
}

export const Route = createFileRoute("/api/datasets/$id/refresh")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        try {
          return json({ status: await readRefreshStatus(callerOf(auth), { datasetId: params.id }) });
        } catch (cause) {
          return failure(cause);
        }
      },
      POST: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const csrf = rejectCrossSiteMutation(request, auth);
        if (csrf) return csrf;
        try {
          await requestRefresh(callerOf(auth), params.id);
          return json({ ok: true });
        } catch (cause) {
          return failure(cause);
        }
      },
    },
  },
});
