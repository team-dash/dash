import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { scanDueSchedules } from "~/server/refresh/scan";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const result = await scanDueSchedules(new Date(), auth.workspace.id);
        return refreshJson({ ok: true, ...result });
      },
    },
  },
});
