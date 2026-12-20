import { createFileRoute } from "@tanstack/react-router";
import { rejectCrossSiteMutation } from "~/server/csrf";
import { isResponse, requireProtectedBrowserSession, requireWorkspace } from "~/server/guard";
import { error, json } from "~/server/http";
import { DatasetError, datasetViewer, getDataset, setDatasetVisibility } from "~/server/services/datasets";
import { getWorkspace, WorkspaceError } from "~/server/services/workspaces";

export const Route = createFileRoute("/api/datasets/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const dataset = await getDataset(datasetViewer(auth), params.id);
        if (!dataset) return error(404, "Dataset not found", "not_found");
        return json({ dataset });
      },
      /** Change who can see the dataset. An API token cannot do this, so a leaked token cannot share data. */
      PATCH: async ({ request, params }) => {
        const session = await requireProtectedBrowserSession(request, "write", "change dataset access");
        if (isResponse(session)) {
          if (session.status === 403) {
            const body = (await session.clone().json()) as { error?: { message?: string } };
            if (body.error?.message?.includes("Session authentication required")) {
              return error(403, "Session authentication required to change dataset access", "forbidden");
            }
          }
          return session;
        }
        const csrf = rejectCrossSiteMutation(request, session);
        if (csrf) return csrf;
        const requestedId = request.headers.get("x-dash-workspace-id");
        const workspaceId = requestedId ?? session.workspaceId;
        if (!workspaceId) return error(403, "The token has no workspace", "forbidden");
        let workspace;
        try {
          workspace = await getWorkspace(session.user, workspaceId);
        } catch (cause) {
          if (cause instanceof WorkspaceError) return error(cause.status, cause.message, "workspace_access");
          throw cause;
        }
        if (workspace.role === "viewer") return error(403, "Editor access required", "forbidden");
        const auth = { ...session, workspace };
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return error(400, "The payload is not JSON.", "invalid_body");
        }
        if (!body || typeof body !== "object" || Array.isArray(body) || !("visibility" in body)) {
          return error(400, "The payload has no visibility.", "invalid_body");
        }
        if (Object.keys(body).length !== 1) return error(400, "The payload has an unknown field.", "invalid_body");
        try {
          const dataset = await setDatasetVisibility(datasetViewer(auth), params.id, body.visibility);
          return json({ dataset });
        } catch (cause) {
          if (cause instanceof DatasetError) return error(cause.status, cause.message, cause.code);
          throw cause;
        }
      },
    },
  },
});
