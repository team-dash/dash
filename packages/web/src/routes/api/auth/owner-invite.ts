import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { createSession } from "~/server/auth";
import { getEnv, multiTenancyEnabled } from "~/server/env";
import { error, json, readJson, sessionCookie } from "~/server/http";
import { ensureSeeded } from "~/server/seed";
import { RegistrationDeniedError } from "~/server/services/account-policy";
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
        if (multiTenancyEnabled()) {
          return error(403, "Registration is closed", "registration_closed");
        }
        await ensureSeeded();
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid owner invite payload", "invalid_body");
        }
        try {
          const user = await claimOwnerInvite(parsed.data);
          const token = await createSession(user.id);
          return json(
            { user },
            {
              status: 201,
              headers: { "set-cookie": sessionCookie(token, getEnv().isProduction) },
            },
          );
        } catch (cause) {
          if (cause instanceof OwnerInviteError) {
            return error(403, cause.message, cause.code);
          }
          if (cause instanceof RegistrationDeniedError) {
            return error(403, cause.message, cause.code);
          }
          throw cause;
        }
      },
    },
  },
});
