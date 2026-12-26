import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { setRefreshSchedule } from "~/server/refresh/actions";
import { readJsonBody, refreshJson } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/schedule")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return auth;
        const body = await readJsonBody(request);
        return refreshJson(
          await setRefreshSchedule(auth, {
            datasetId: typeof body.datasetId === "string" ? body.datasetId : undefined,
            timezone: body.timezone,
            cron: body.cron,
            enabled: body.enabled,
          }),
        );
      },
    },
  },
});
