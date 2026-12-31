import { z } from "zod";
import { EmailNotSentError } from "../email.ts";
import { multiTenancyEnabled } from "../env.ts";
import { error } from "../http.ts";
import { TooManyInvitationsError } from "../services/members.ts";
import { EmailDomainNotAllowedError } from "../services/account-policy.ts";
import { TooManyAttemptsError } from "../sign-in-limit.ts";
import { OrganizationNameTakenError } from "../tenancy/registry.ts";
import { authenticateOperator, sessionOperator } from "./operators.ts";
import { OperatorChangeError } from "./organizations.ts";
import type { OperatorDoc } from "./store.ts";

type Handler = (context: { request: Request; params: Record<string, string> }) => Promise<Response>;

function errorResponse(cause: unknown): Response {
  if (cause instanceof OperatorChangeError) return error(cause.status, cause.message, "change_refused");
  if (cause instanceof TooManyAttemptsError) return error(429, cause.message, "too_many_attempts");
  if (cause instanceof TooManyInvitationsError) return error(429, cause.message, "too_many_invitations");
  if (cause instanceof OrganizationNameTakenError) return error(409, cause.message, "name_taken");
  if (cause instanceof EmailDomainNotAllowedError) return error(400, cause.message, "email_domain");
  if (cause instanceof EmailNotSentError) return error(502, cause.message, "email_not_sent");
  throw cause;
}

/** A route of the operator area. An install with one organization does not have this area. */
export function operatorArea(handler: Handler): Handler {
  return async (context) => {
    if (!multiTenancyEnabled()) return error(404, "This server has no operator area", "not_found");
    return handler(context).catch(errorResponse);
  };
}

/** A route that reads. It needs an operator session. */
export function operatorRead(handler: (operator: OperatorDoc) => Promise<Response>): Handler {
  return operatorArea(async ({ request }) => {
    const operator = await sessionOperator(request);
    return operator ? handler(operator) : error(401, "Sign in as an operator", "unauthenticated");
  });
}

/**
 * A route that makes a change. It needs an operator session and the password
 * again. A script in a page of the app could use an open session, but it does
 * not have the password.
 */
export function operatorChange<T extends z.ZodType>(
  schema: T,
  handler: (operator: OperatorDoc, input: z.infer<T>, params: Record<string, string>) => Promise<Response>,
): Handler {
  return operatorArea(async ({ request, params }) => {
    const operator = await sessionOperator(request);
    if (!operator) return error(401, "Sign in as an operator", "unauthenticated");
    const body: unknown = await request.json().catch(() => undefined);
    const password = z.object({ password: z.string().min(1) }).safeParse(body);
    if (!password.success) return error(400, "Enter your password", "password_required");
    const input = schema.safeParse(body);
    if (!input.success) {
      return error(400, input.error.issues[0]?.message ?? "The request is not valid", "invalid_body");
    }
    if (!(await authenticateOperator(request, operator.email, password.data.password))) {
      return error(403, "The password is not correct", "invalid_password");
    }
    return handler(operator, input.data, params);
  });
}
