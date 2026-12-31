import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error, json } from "~/server/http";
import { setAccountDisabled } from "~/server/operator/accounts";
import { audited } from "~/server/operator/audit";
import { operatorChange } from "~/server/operator/http";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  disabled: z.boolean(),
});

export const Route = createFileRoute("/operator/api/accounts")({
  server: {
    handlers: {
      PATCH: operatorChange(bodySchema, async (operator, { email, disabled }) => {
        const action = disabled ? "disable_account" : "enable_account";
        const found = await audited({ operator: operator.email, action, target: email }, () =>
          setAccountDisabled(email, disabled),
        );
        return found ? json({ ok: true }) : error(404, "No account has this email", "not_found");
      }),
    },
  },
});
