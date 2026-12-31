import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { clientAddress } from "~/server/client-address";
import { error, json } from "~/server/http";
import { takeAttempt } from "~/server/limits";
import { operatorArea } from "~/server/operator/http";
import {
  MIN_PASSWORD,
  OperatorSetupError,
  claimOperatorInvite,
  operatorCookie,
  startOperatorSession,
} from "~/server/operator/operators";

const bodySchema = z.object({
  token: z.string().min(16).max(200),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  name: z.string().trim().min(1, "Enter your name").max(120),
  password: z.string().min(MIN_PASSWORD, `Use a password with ${MIN_PASSWORD} characters or more`).max(200),
});

export const Route = createFileRoute("/operator/api/setup")({
  server: {
    handlers: {
      POST: operatorArea(async ({ request }) => {
        if (!(await takeAttempt(`operator-setup:${clientAddress(request)}`, 20, 60 * 60 * 1000))) {
          return error(429, "Too many attempts. Try again in 1 hour.", "too_many_attempts");
        }
        const body = bodySchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return error(400, body.error.issues[0]?.message ?? "Invalid request", "invalid_body");
        try {
          const operator = await claimOperatorInvite(body.data);
          const { email, name } = operator;
          return json(
            { operator: { email, name } },
            { status: 201, headers: { "set-cookie": operatorCookie(await startOperatorSession(operator)) } },
          );
        } catch (cause) {
          if (cause instanceof OperatorSetupError) return error(400, cause.message, cause.code);
          throw cause;
        }
      }),
    },
  },
});
