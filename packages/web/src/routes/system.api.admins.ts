import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { json } from "~/server/http";
import { addSystemAdmin, listSystemAdmins, removeSystemAdmin } from "~/server/system/admins";
import { audited } from "~/server/system/audit";
import { systemChange, systemRead } from "~/server/system/http";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  systemAdmin: z.boolean(),
});

export const Route = createFileRoute("/system/api/admins")({
  server: {
    handlers: {
      GET: systemRead(async () => json({ admins: await listSystemAdmins() })),
      PATCH: systemChange(bodySchema, async ({ email: by }, { email, systemAdmin }) => {
        const action = systemAdmin ? "add_system_admin" : "remove_system_admin";
        await audited({ by, action, target: email }, () => (systemAdmin ? addSystemAdmin(email) : removeSystemAdmin(email, by)));
        return json({ ok: true });
      }),
    },
  },
});
