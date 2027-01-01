import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error, json } from "~/server/http";
import { audited, type AuditEntry } from "~/server/system/audit";
import { systemChange } from "~/server/system/http";
import {
  changeLimits,
  changePrivateRanges,
  complete,
  findOrganization,
  inviteAdmin,
  join,
  leave,
  resume,
  startDeletion,
  stopDeletion,
  suspend,
} from "~/server/system/organizations";
import type { AccountDoc } from "~/server/tenancy/accounts";
import { renameOrganization, type OrganizationDoc } from "~/server/tenancy/registry";

const limit = (max: number) => z.number().int().min(1).max(max);
const name = z.string().trim().min(1, "Enter a name").max(80, "Use a name with 80 characters or less");

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("complete") }),
  z.object({ action: z.literal("rename"), name }),
  z.object({ action: z.literal("suspend") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("delete"), name }),
  z.object({ action: z.literal("keep") }),
  z.object({ action: z.literal("invite_admin"), email: z.string().trim().toLowerCase().email() }),
  z.object({ action: z.literal("join") }),
  z.object({ action: z.literal("leave") }),
  z.object({ action: z.literal("private_ranges"), ranges: z.array(z.string().trim().max(64)).max(50) }),
  z.object({
    action: z.literal("limits"),
    limits: z.object({
      queries: limit(1_000),
      jobs: limit(100_000),
      sources: limit(10_000),
      rows: limit(10_000_000_000),
    }),
  }),
]);

type Change = Pick<AuditEntry, "action" | "detail"> & { run: () => Promise<void> };

function changeOf(row: OrganizationDoc, input: z.infer<typeof bodySchema>, admin: AccountDoc): Change {
  switch (input.action) {
    case "complete":
      return { action: "complete_organization", run: () => complete(row) };
    case "rename":
      return {
        action: "rename_organization",
        detail: `New name: ${input.name}`,
        run: () => renameOrganization(row._id, input.name),
      };
    case "suspend":
      return { action: "suspend_organization", run: () => suspend(row) };
    case "resume":
      return { action: "resume_organization", run: () => resume(row) };
    case "delete":
      return { action: "delete_organization", run: () => startDeletion(row, input.name) };
    case "keep":
      return { action: "keep_organization", run: () => stopDeletion(row) };
    case "invite_admin":
      return { action: "invite_admin", detail: input.email, run: () => inviteAdmin(row, input.email) };
    case "join":
      return { action: "join_organization", run: () => join(row, admin) };
    case "leave":
      return { action: "leave_organization", run: () => leave(row, admin) };
    case "private_ranges":
      return {
        action: "change_private_ranges",
        detail: input.ranges.join(", ") || "None",
        run: () => changePrivateRanges(row, input.ranges),
      };
    case "limits":
      return {
        action: "change_limits",
        detail: JSON.stringify(input.limits),
        run: () => changeLimits(row, input.limits),
      };
  }
}

export const Route = createFileRoute("/system/api/organizations/$id")({
  server: {
    handlers: {
      PATCH: systemChange(bodySchema, async (admin, input, params) => {
        const row = await findOrganization(params.id ?? "");
        if (!row) return error(404, "Organization not found", "not_found");
        const { run, ...change } = changeOf(row, input, admin);
        await audited({ ...change, by: admin.email, organizationId: row._id, target: row.name }, run);
        return json({ ok: true });
      }),
    },
  },
});
