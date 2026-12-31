import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { confirmEmail } from "~/server/account-email";
import { emailVerificationEnabled } from "~/server/env";
import { error, readJson } from "~/server/http";
import { signInResponse } from "~/server/sign-in";
import { tooManyAttempts } from "~/server/sign-in-limit";

const bodySchema = z.object({
  token: z.string().min(1).max(200),
  password: z.string().min(1),
});

export const Route = createFileRoute("/api/auth/verify-email")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!emailVerificationEnabled()) return error(404, "Email verification is off", "not_available");
        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) return error(400, "Invalid payload", "invalid_body");
        const result = await confirmEmail(request, parsed.data.token, parsed.data.password).catch(tooManyAttempts);
        if (result instanceof Response) return result;
        if (result === "invalid_link") return error(404, "This link is invalid or has expired", "link_invalid");
        if (result === "invalid_password") return error(401, "The password is not correct", "invalid_credentials");
        return signInResponse({ id: result.accountId }, { passwordHash: result.passwordHash });
      },
    },
  },
});
