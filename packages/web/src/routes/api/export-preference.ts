import { createFileRoute } from "@tanstack/react-router";
import { isResponse, requireUser } from "~/server/guard";
import { json } from "~/server/http";
import { isParseFailure, mergeFailure, parseBody, preferenceBodySchema } from "~/merge/http";
import { mergeServices } from "~/merge/services";

export const Route = createFileRoute("/api/export-preference")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireUser(request, "read");
        if (isResponse(auth)) return auth;
        try {
          const preferences = await mergeServices().preferences.read();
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
          const preferences = await mergeServices().preferences.write(parsed);
          return json({ preferences });
        } catch (cause) {
          return mergeFailure(cause);
        }
      },
    },
  },
});
