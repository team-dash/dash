import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { json } from "~/server/http";
import { getDependencyMap } from "~/server/refresh/tools";

export const Route = createFileRoute("/api/refresh/dependencies")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return auth;
        const url = new URL(request.url);
        const result = await getDependencyMap(auth, {
          fromKind: url.searchParams.get("fromKind") ?? undefined,
          fromId: url.searchParams.get("fromId") ?? undefined,
          toKind: url.searchParams.get("toKind") ?? undefined,
          toId: url.searchParams.get("toId") ?? undefined,
        });
        return json(result, { status: result.ok ? 200 : result.code === "not_found" ? 404 : 400 });
      },
    },
  },
});
