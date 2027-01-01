import { z } from "zod";
import { EmailTakenError } from "../auth.ts";
import { EmailNotSentError } from "../email.ts";
import { error } from "../http.ts";
import { TooManyInvitationsError } from "../services/members.ts";
import { EmailDomainNotAllowedError } from "../services/account-policy.ts";
import { TooManyAttemptsError } from "../sign-in-limit.ts";
import type { AccountDoc } from "../tenancy/accounts.ts";
import { OrganizationNameTakenError } from "../tenancy/registry.ts";
import { confirmAccount, sessionSystemAdmin } from "./admins.ts";
import { SystemChangeError } from "./organizations.ts";

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

function errorResponse(cause: unknown): Response {
  if (cause instanceof SystemChangeError) return error(cause.status, cause.message, "change_refused");
  if (cause instanceof TooManyAttemptsError) return error(429, cause.message, "too_many_attempts");
  if (cause instanceof TooManyInvitationsError) return error(429, cause.message, "too_many_invitations");
  if (cause instanceof OrganizationNameTakenError) return error(409, cause.message, "name_taken");
  if (cause instanceof EmailDomainNotAllowedError) return error(400, cause.message, "email_domain");
  if (cause instanceof EmailTakenError) return error(409, "This person is a member of the organization.", "email_taken");
  if (cause instanceof EmailNotSentError) return error(502, cause.message, "email_not_sent");
  throw cause;
}

const refuse = () => error(403, "Only a System Admin can do this", "forbidden");

/** A route of the system area. */
export function systemArea(handler: Handler): Handler {
  return (context) => handler(context).catch(errorResponse);
}

/** A route that reads. Only a System Admin can use it. */
export function systemRead(handler: (admin: AccountDoc) => Promise<Response>): Handler {
  return systemArea(async ({ request }) => {
    const admin = await sessionSystemAdmin(request);
    return admin ? handler(admin) : refuse();
  });
}

/**
 * A route that makes a change. It needs a System Admin and the password
 * again. A script in a page of the app could use an open session, but it does
 * not have the password.
 */
export function systemChange<T extends z.ZodType>(
  schema: T,
  handler: (admin: AccountDoc, input: z.infer<T>, params: Record<string, string>) => Promise<Response>,
): Handler {
  return systemArea(async ({ request, params }) => {
    const admin = await sessionSystemAdmin(request);
    if (!admin) return refuse();
    const body: unknown = await request.json().catch(() => undefined);
    const password = z.object({ password: z.string().min(1) }).safeParse(body);
    if (!password.success) return error(400, "Enter your password", "password_required");
    const input = schema.safeParse(body);
    if (!input.success) {
      return error(400, input.error.issues[0]?.message ?? "The request is not valid", "invalid_body");
    }
    if (!(await confirmAccount(admin, password.data.password))) {
      return error(403, "The password is not correct", "invalid_password");
    }
    return handler(admin, input.data, params);
  });
}
