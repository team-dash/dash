import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { passwordHashOf } from "~/server/account-email";
import { authenticateAccountPassword, authenticatePassword } from "~/server/auth";
import { emailVerificationEnabled, multiTenancyEnabled } from "~/server/env";
import { error, readJson } from "~/server/http";
import { ensureSeeded } from "~/server/seed";
import { signInResponse } from "~/server/sign-in";
import { limitedPasswordCheck, tooManyAttempts } from "~/server/sign-in-limit";

const bodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const Route = createFileRoute("/api/auth/login")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeeded();
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid login payload", "invalid_body");
        }
        const authenticate = multiTenancyEnabled() ? authenticateAccountPassword : authenticatePassword;
        const email = parsed.data.email.trim().toLowerCase();
        // Only a server that sends email can set a new password from outside a session.
        const passwordHash = emailVerificationEnabled() ? await passwordHashOf({ email }) : undefined;
        const user = await limitedPasswordCheck(request, email, () => authenticate(email, parsed.data.password)).catch(
          tooManyAttempts,
        );
        if (user instanceof Response) return user;
        if (!user) {
          return error(401, "Invalid email or password", "invalid_credentials");
        }
        return signInResponse(user, { passwordHash });
      },
    },
  },
});
