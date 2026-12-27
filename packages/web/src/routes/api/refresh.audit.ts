import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireWorkspace } from "~/server/guard";
import { getRefreshAudit } from "~/server/refresh/actions";
import { refreshJson, refreshAuthFailure } from "~/server/refresh/rest";

export const Route = createFileRoute("/api/refresh/audit")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireWorkspace(request, "read");
        if (isResponse(auth)) return refreshAuthFailure(auth);
        const url = new URL(request.url);
        const datasetId = url.searchParams.get("datasetId") ?? undefined;
        const pageRaw = url.searchParams.get("page");
        const pageSizeRaw = url.searchParams.get("pageSize");
        const page = pageRaw ? Number(pageRaw) : undefined;
        const pageSize = pageSizeRaw ? Number(pageSizeRaw) : undefined;
        return refreshJson(
          await getRefreshAudit(auth, {
            datasetId,
            ...(page !== undefined && Number.isFinite(page) ? { page } : {}),
            ...(pageSize !== undefined && Number.isFinite(pageSize) ? { pageSize } : {}),
          }),
        );
      },
    },
  },
});
