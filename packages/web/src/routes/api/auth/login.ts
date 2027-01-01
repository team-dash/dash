import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { passwordHashOf } from "~/server/account-email";
import { authenticatePassword } from "~/server/auth";
import { error, readJson } from "~/server/http";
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
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid login payload", "invalid_body");
        }
        const email = parsed.data.email.trim().toLowerCase();
        // A person can set a new password by email during this check.
        const passwordHash = await passwordHashOf({ email });
        const user = await limitedPasswordCheck(request, email, () => authenticatePassword(email, parsed.data.password)).catch(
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
