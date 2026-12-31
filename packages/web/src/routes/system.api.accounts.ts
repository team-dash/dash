import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error, json } from "~/server/http";
import { setAccountDisabled } from "~/server/system/accounts";
import { audited } from "~/server/system/audit";
import { systemChange } from "~/server/system/http";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  disabled: z.boolean(),
});

export const Route = createFileRoute("/system/api/accounts")({
  server: {
    handlers: {
      PATCH: systemChange(bodySchema, async (admin, { email, disabled }) => {
        if (disabled && email === admin.email) return error(409, "You cannot disable your own account.", "own_account");
        const action = disabled ? "disable_account" : "enable_account";
        const found = await audited({ by: admin.email, action, target: email }, () =>
          setAccountDisabled(email, disabled),
        );
        return found ? json({ ok: true }) : error(404, "No account has this email", "not_found");
      }),
    },
  },
});
