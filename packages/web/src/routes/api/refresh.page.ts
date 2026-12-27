import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getRefreshPage } from "~/server/refresh/page";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/page")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const url = new URL(request.url);
        const page = Number(url.searchParams.get("auditPage") ?? "1");
        const pageSize = Number(url.searchParams.get("auditPageSize") ?? "20");
        return refreshJson(
          await getRefreshPage(auth, {
            auditPage: Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1,
            auditPageSize: Number.isFinite(pageSize) ? Math.min(100, Math.max(1, Math.floor(pageSize))) : 20,
          }),
        );
      },
    },
  },
});
