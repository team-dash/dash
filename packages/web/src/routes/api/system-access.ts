import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireAdminSession } from "~/server/guard";
import { json } from "~/server/http";
import { readAccess } from "~/server/system/audit";
import { requireOrganization } from "~/server/tenancy/context";

/** The admins of an organization see when a System Admin joined or left it. */
export const Route = createFileRoute("/api/system-access")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) return auth;
        return json({ entries: await readAccess(requireOrganization().id) });
      },
    },
  },
});
