import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { setRefreshSchedule } from "~/server/refresh/actions";
import { refreshToolGate } from "~/server/refresh/permissions";
import { readJsonBody, refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/schedule")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "write");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const denied = await refreshToolGate(auth, "set_refresh_schedule");
        if (denied) return refreshJson(denied);
        const body = await readJsonBody(request);
        return refreshJson(
          await setRefreshSchedule(auth, {
            datasetId: typeof body.datasetId === "string" ? body.datasetId : undefined,
            timezone: body.timezone,
            cron: body.cron,
            enabled: body.enabled,
            kind: body.kind,
            intervalMinutes: body.intervalMinutes,
            hour: body.hour,
            minute: body.minute,
            weekday: body.weekday,
            monthDay: body.monthDay,
            paused: body.paused,
            groupId: body.groupId,
          }),
        );
      },
    },
  },
});
