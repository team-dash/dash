import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { validateDependencies } from "~/server/refresh/tools";
import { refreshToolGate } from "~/server/refresh/permissions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/validate-dependencies")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const denied = await refreshToolGate(auth, "validate_dependencies");
        if (denied) return refreshJson(denied);
        return refreshJson(await validateDependencies(auth));
      },
    },
  },
});
