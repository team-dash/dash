import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { USER_ROLES } from "@dash/core";
import { EmailTakenError } from "~/server/auth";
import { isResponse, requireAdminSession } from "~/server/guard";
import { error, json, readJson } from "~/server/http";
import { EmailDomainNotAllowedError } from "~/server/services/account-policy";
import { EmailNotSentError } from "~/server/email";
import { emailVerificationEnabled } from "~/server/env";
import { TooManyInvitationsError, invitePerson, listInvitations } from "~/server/services/members";

const createSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(USER_ROLES),
});

export const Route = createFileRoute("/api/invitations/")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) {
          return auth;
        }
        return json({ invitations: await listInvitations(), byEmail: emailVerificationEnabled() });
      },
      POST: async ({ request }) => {
        const auth = await requireAdminSession(request);
        if (isResponse(auth)) {
          return auth;
        }
        const parsed = createSchema.safeParse(await readJson(request).catch(() => null));
        if (!parsed.success) {
          return error(400, "Invalid invitation payload", "invalid_body");
        }
        try {
          const issued = await invitePerson({
            email: parsed.data.email,
            role: parsed.data.role,
            invitedBy: auth.user.id,
          });
          return json(issued, { status: 201 });
        } catch (cause) {
          if (cause instanceof EmailTakenError) {
            return error(409, "That email already belongs to a member", "email_taken");
          }
          if (cause instanceof EmailDomainNotAllowedError) {
            return error(403, cause.message, "domain_not_allowed");
          }
          if (cause instanceof TooManyInvitationsError) {
            return error(429, cause.message, "too_many_invitations");
          }
          if (cause instanceof EmailNotSentError) {
            return error(502, cause.message, "email_not_sent");
          }
          throw cause;
        }
      },
    },
  },
});
