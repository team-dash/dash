import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error, json } from "~/server/http";
import { audited } from "~/server/operator/audit";
import { operatorArea, operatorRead } from "~/server/operator/http";
import {
  authenticateOperator,
  endOperatorSession,
  operatorCookie,
  startOperatorSession,
} from "~/server/operator/operators";

const bodySchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1) });

/** The API of the operator area is below `/operator`, so one access rule of a proxy covers all of it. */
export const Route = createFileRoute("/operator/api/session")({
  server: {
    handlers: {
      GET: operatorRead(async ({ email, name }) => json({ operator: { email, name } })),
      POST: operatorArea(async ({ request }) => {
        const body = bodySchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return error(400, "Enter your email and password", "invalid_body");
        const { email, password } = body.data;
        const operator = await authenticateOperator(request, email, password);
        if (!operator) return error(401, "Invalid email or password", "invalid_credentials");
        const token = await audited({ operator: email, action: "sign_in", target: email }, () =>
          startOperatorSession(operator),
        );
        return json(
          { operator: { email, name: operator.name } },
          { headers: { "set-cookie": operatorCookie(token) } },
        );
      }),
      DELETE: operatorArea(async ({ request }) => {
        await endOperatorSession(request);
        return json({ ok: true }, { headers: { "set-cookie": operatorCookie("") } });
      }),
    },
  },
});
