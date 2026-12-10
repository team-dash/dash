import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireUser } from "~/server/guard";
import { json, type AuthContext } from "~/server/http";
import { publicOrigin } from "~/server/oauth";
import { ensurePersonalWorkspace } from "~/server/services/workspaces";
import { isParseFailure, mergeFailure, parseBody, preferenceBodySchema } from "~/merge/http";
import { mergeServices } from "~/merge/services";

export const Route = createFileRoute("/api/export-preference")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) return auth;
        try {
          const preferences = await (await servicesFor(request, auth)).preferences.read();
          return json({ preferences });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
      PUT: async ({ request }) => {
        const auth = await requireUser(request, "write");
        if (isResponse(auth)) return auth;
        const parsed = await parseBody(request, preferenceBodySchema);
        if (isParseFailure(parsed)) return parsed;
        try {
          const preferences = await (await servicesFor(request, auth)).preferences.write(parsed);
          return json({ preferences });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
    },
  },
});

async function servicesFor(request: Request, auth: AuthContext) {
  const workspaceId = auth.workspaceId ?? (await ensurePersonalWorkspace(auth.user.id));
  return mergeServices({
    workspaceId,
    userId: auth.user.id,
    // The preference store does not read datasets.
    canEdit: false,
    canManage: false,
    origin: publicOrigin(request),
  });
}
