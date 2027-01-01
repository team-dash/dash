import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { json } from "~/server/http";
import { audited } from "~/server/system/audit";
import { systemChange, systemRead } from "~/server/system/http";
import { findOrganization, inviteAdmin, listForSystem } from "~/server/system/organizations";
import { createOrganization } from "~/server/tenancy/provisioning";

const bodySchema = z.object({
  name: z.string().trim().min(1, "Enter a name").max(80, "Use a name with 80 characters or less"),
  adminEmail: z.string().trim().toLowerCase().email("Enter a valid email address for the first admin"),
});

export const Route = createFileRoute("/system/api/organizations/")({
  server: {
    handlers: {
      GET: systemRead(async (admin) => json({ organizations: await listForSystem(admin) })),
      POST: systemChange(bodySchema, async (admin, { name, adminEmail }) => {
        const entry = { by: admin.email, action: "create_organization", target: name } as const;
        const { id } = await audited({ ...entry, detail: `First admin: ${adminEmail}` }, () => createOrganization(name));
        const row = await findOrganization(id);
        // The organization exists now. After a failed email, the System Admin can send the invitation again.
        const invited = await inviteAdmin(row!, adminEmail).then(
          () => true,
          (cause: unknown) => {
            console.error(`Dash could not invite the first admin of organization ${id}.`, cause);
            return false;
          },
        );
        return json({ id, invited }, { status: 201 });
      }),
    },
  },
});
