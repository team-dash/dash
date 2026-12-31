import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { EmailTakenError, createSession, sessionAccount } from "~/server/auth";
import { getEnv, multiTenancyEnabled } from "~/server/env";
import { error, json, readJson, sessionCookie } from "~/server/http";
import { ensureSeeded } from "~/server/seed";
import { EmailDomainNotAllowedError } from "~/server/services/account-policy";
import { AccountSignInRequiredError, acceptInvitation } from "~/server/services/members";
import { withInvitationOrganization } from "~/server/tenancy/invitations";

const token = z.string().min(1).max(200);

/** `join` uses the signed-in account. Only a server with more than one organization accepts it. */
const bodySchema = z.union([
  z.object({ token, join: z.literal(true) }),
  z.object({ token, name: z.string().trim().min(1).max(80), password: z.string().min(8) }),
]);

/** Accepting an invitation works even while open registration is turned off. */
export const Route = createFileRoute("/api/auth/invitation/accept")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await ensureSeeded();
        const parsed = bodySchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) {
          return error(400, "Invalid invitation payload", "invalid_body");
        }
        const body = parsed.data;
        const account = "join" in body && multiTenancyEnabled() ? await sessionAccount(request) : undefined;
        if ("join" in body && !account) {
          return error(401, "Authentication required", "unauthenticated");
        }
        let user;
        try {
          user = await withInvitationOrganization(body.token, () =>
            acceptInvitation("join" in body ? { token: body.token, accountId: account!._id } : body),
          );
        } catch (cause) {
          if (cause instanceof AccountSignInRequiredError) {
            return error(409, cause.message, "sign_in_required");
          }
          if (cause instanceof EmailTakenError) {
            return error(409, "An account with this email already exists. Log in instead.", "email_taken");
          }
          if (cause instanceof EmailDomainNotAllowedError) {
            return error(403, cause.message, "domain_not_allowed");
          }
          throw cause;
        }
        if (!user) {
          return error(404, "This invitation is invalid or has expired", "invitation_invalid");
        }
        if (account) {
          // The person keeps the session that they already have.
          return json({ user }, { status: 201 });
        }
        const token = await createSession(user.id);
        return json(
          { user },
          {
            status: 201,
            headers: { "set-cookie": sessionCookie(token, getEnv().isProduction) },
          },
        );
      },
    },
  },
});
