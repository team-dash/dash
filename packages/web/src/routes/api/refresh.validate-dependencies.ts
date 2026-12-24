import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { validateDependencies } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/validate-dependencies")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        return json(await validateDependencies(auth));
      },
    },
  },
});
