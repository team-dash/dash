import { createFileRoute } from "@tanstack/react-router";
import { bearerToken, error, json } from "~/server/http";
import { isSchedulerSecret, schedulerMode, schedulerTick } from "~/server/scheduler";

/** A scheduler sends this request to start the work that is due. It has no input, so it cannot select the work. */
export const Route = createFileRoute("/api/system/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (schedulerMode() !== "external") return error(404, "This server has no external scheduler", "not_found");
        if (!isSchedulerSecret(bearerToken(request))) {
          return error(401, "The scheduler secret is not correct", "unauthenticated");
        }
        const summary = await schedulerTick();
        return summary === "busy" ? json({ ok: true, busy: true }, { status: 202 }) : json({ ok: true, ...summary });
      },
    },
  },
});
