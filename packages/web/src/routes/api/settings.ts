import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { isResponse, requireSession, requireUser } from "~/server/guard";
import { error, isAdmin, json, readJson } from "~/server/http";
import { getSettings, InvalidEmailDomainError, OperatorSettingError, updateSettings } from "~/server/services/settings";

const bodySchema = z.object({
  name: z.string().min(1).max(80).optional(),
  allowRegistration: z.boolean().optional(),
  allowedEmailDomains: z.array(z.string().max(300)).max(100).optional(),
});

export const Route = createFileRoute("/api/settings")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) {
          return auth;
        }
        return json({ settings: await getSettings() });
      },
      PATCH: async ({ request }) => {
        const auth = await requireSession(request, "write", "change organization settings");
        if (isResponse(auth)) {
          return auth;
        }
        if (!isAdmin(auth.user)) {
          return error(403, "Admin role required", "forbidden");
        }
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid settings payload", "invalid_body");
        }
        try {
          return json({ settings: await updateSettings(parsed.data) });
        } catch (cause) {
          if (cause instanceof InvalidEmailDomainError) {
            return error(400, cause.message, "invalid_domain");
          }
          if (cause instanceof OperatorSettingError) {
            return error(403, cause.message, "operator_setting");
          }
          throw cause;
        }
      },
    },
  },
});
