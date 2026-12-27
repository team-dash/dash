import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getDependencyMap } from "~/server/refresh/tools";
import { refreshToolGate } from "~/server/refresh/permissions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/dependencies")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const url = new URL(request.url);
        const denied = await refreshToolGate(auth, "get_dependency_map");
        if (denied) return refreshJson(denied);
        const result = await getDependencyMap(auth, {
          fromKind: url.searchParams.get("fromKind") ?? undefined,
          fromId: url.searchParams.get("fromId") ?? undefined,
          toKind: url.searchParams.get("toKind") ?? undefined,
          toId: url.searchParams.get("toId") ?? undefined,
        });
        return refreshJson(result);
      },
    },
  },
});
