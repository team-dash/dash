import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { sendPasswordReset } from "~/server/account-email";
import { emailVerificationEnabled } from "~/server/env";
import { error, json, readJson } from "~/server/http";

const bodySchema = z.object({ email: z.string().trim().toLowerCase().email() });

export const Route = createFileRoute("/api/auth/password-reset/request")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!emailVerificationEnabled()) return error(404, "Password reset by email is off", "not_available");
        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) return error(400, "Invalid payload", "invalid_body");
        // The answer does not wait for the email. Its time and text are the same for an unknown address.
        void sendPasswordReset(parsed.data.email).catch((cause: unknown) => {
          console.error("Dash could not send a password email.", cause instanceof Error ? cause.message : cause);
        });
        return json({ ok: true }, { status: 202 });
      },
    },
  },
});
