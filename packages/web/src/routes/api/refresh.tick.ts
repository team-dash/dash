import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { refreshActor, refreshRoleGate } from "~/server/refresh/permissions";
import { drainRefreshJobs } from "~/server/refresh/runner";
import { scanDueSchedules } from "~/server/refresh/scan";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const actor = refreshActor(auth);
        if (!actor.scopes.includes("write") || !actor.canEdit) {
          return refreshJson({
            ok: false,
            code: "role_forbidden",
            message: "This action needs the Data Management role.",
          });
        }
        const denied = refreshRoleGate(actor, "data_management");
        if (denied) return refreshJson(denied);
        try {
          const result = await scanDueSchedules(new Date(), auth.workspace.id);
          await drainRefreshJobs(auth.workspace.id);
          return refreshJson({ ok: true, ...result });
        } catch {
          return json(
            { ok: false, code: "scan_failed", message: "The refresh schedule scan failed." },
            { status: 500 },
          );
        }
      },
    },
  },
});
