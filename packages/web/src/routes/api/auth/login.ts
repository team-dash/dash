import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { authenticateAccountPassword, authenticatePassword } from "~/server/auth";
import { multiTenancyEnabled } from "~/server/env";
import { error, readJson } from "~/server/http";
import { ensureSeeded } from "~/server/seed";
import { signInResponse } from "~/server/sign-in";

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
        const user = await authenticate(parsed.data.email.trim().toLowerCase(), parsed.data.password);
        if (!user) {
          return error(401, "Invalid email or password", "invalid_credentials");
        }
        return signInResponse(user);
      },
    },
  },
});
