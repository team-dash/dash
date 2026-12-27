import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { reportRefreshIssue } from "~/server/refresh/actions";
import { readJsonBody, refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/issues")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const body = await readJsonBody(request);
        return refreshJson(
          await reportRefreshIssue(auth, {
            targetKind: typeof body.targetKind === "string" ? body.targetKind : undefined,
            targetId: typeof body.targetId === "string" ? body.targetId : undefined,
            message: typeof body.message === "string" ? body.message : undefined,
          }),
        );
      },
    },
  },
});
