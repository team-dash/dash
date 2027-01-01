import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { sendVerificationEmail } from "~/server/account-email";
import { EmailNotSentError } from "~/server/email";
import { error, json, readJson } from "~/server/http";
import { claimOwnerInvite, OwnerInviteError } from "~/server/services/owner-invite";

const bodySchema = z.object({
  token: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(80),
});

export const Route = createFileRoute("/api/auth/owner-invite")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid owner invite payload", "invalid_body");
        }
        try {
          const account = await claimOwnerInvite(parsed.data);
          await sendVerificationEmail(account._id);
          return json({ ok: true }, { status: 201 });
        } catch (cause) {
          if (cause instanceof OwnerInviteError) {
            return error(403, cause.message, cause.code);
          }
          // The account exists now. A sign-in sends the email again.
          if (cause instanceof EmailNotSentError) return error(502, cause.message, "email_not_sent");
          throw cause;
        }
      },
    },
  },
});
