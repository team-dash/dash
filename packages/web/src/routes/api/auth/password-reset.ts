import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resetPassword } from "~/server/account-email";
import { emailVerificationEnabled } from "~/server/env";
import { error, json, readJson } from "~/server/http";

const bodySchema = z.object({
  token: z.string().min(1).max(200),
  password: z.string().min(8),
});

/** Set a new password with an emailed link. The person then signs in. */
export const Route = createFileRoute("/api/auth/password-reset")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!emailVerificationEnabled()) return error(404, "Password reset by email is off", "not_available");
        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) return error(400, "Invalid payload", "invalid_body");
        if (!(await resetPassword(request, parsed.data.token, parsed.data.password))) {
          return error(404, "This link is invalid or has expired", "link_invalid");
        }
        return json({ ok: true });
      },
    },
  },
});
