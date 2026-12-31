import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { endOtherSessions } from "~/server/account-email";
import { authenticateAccountPassword, updateUser } from "~/server/auth";
import { multiTenancyEnabled } from "~/server/env";
import { isResponse, requireSession } from "~/server/guard";
import { error, json, readJson, sessionTokenOf } from "~/server/http";
import { limitedPasswordCheck, tooManyAttempts } from "~/server/sign-in-limit";

const bodySchema = z.object({
  name: z.string().min(1).max(80).optional(),
  password: z.string().min(8).optional(),
  /** Necessary for a new password on a server with many organizations. */
  currentPassword: z.string().optional(),
});

export const Route = createFileRoute("/api/users/me")({
  server: {
    handlers: {
      PATCH: async ({ request }) => {
        // A token cannot change the password, so a leaked token cannot take over the account.
        const auth = await requireSession(request, "write", "change your profile");
        if (isResponse(auth)) {
          return auth;
        }
        const parsed = bodySchema.safeParse(await readJson(request));
        if (!parsed.success) {
          return error(400, "Invalid profile payload", "invalid_body");
        }
        const { currentPassword = "", ...patch } = parsed.data;
        const confirm = patch.password !== undefined && multiTenancyEnabled();
        if (confirm) {
          // A script in the page or an open computer has the session, but not the password.
          const { email } = auth.user;
          const correct = await limitedPasswordCheck(request, email, () =>
            authenticateAccountPassword(email, currentPassword),
          ).catch(tooManyAttempts);
          if (correct instanceof Response) return correct;
          if (!correct) return error(403, "The current password is not correct", "invalid_credentials");
        }
        const user = await updateUser(auth.user.id, patch);
        if (confirm) await endOtherSessions(auth.user.id, sessionTokenOf(request));
        return json({ user });
      },
    },
  },
});
