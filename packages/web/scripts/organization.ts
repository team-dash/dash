/**
 * Manage organizations from a development computer.
 *
 *   pnpm org create --name Acme --email you@example.com
 *   pnpm org list
 *   pnpm org verify --email you@example.com
 *   pnpm org system-admin [--hours 24]
 *   pnpm org system-admin --remove --email you@example.com
 *   DASH_OLD_SECRET=... pnpm org change-secret
 *
 * `create` makes an organization and sends an invitation to its first admin.
 * With no email settings, the invitation appears in the terminal. `verify`
 * marks the address of one account as confirmed. `system-admin` prints a
 * one-time link for a new System Admin. It needs the DASH_SECRET and the
 * DASH_PUBLIC_URL of the server, and no database.
 * `change-secret` protects the keys of all organizations with the new DASH_SECRET.
 * This script does not run on a production host.
 */
import { parseArgs } from "node:util";
import { markEmailVerified } from "../src/server/account-email.ts";
import { closeDb } from "../src/server/db.ts";
import { SYSTEM, invitePerson } from "../src/server/services/members.ts";
import { COMMAND_LINE, audited } from "../src/server/system/audit.ts";
import { LINK_HOURS, MAX_LINK_HOURS, newSystemAdminLink, removeSystemAdmin } from "../src/server/system/admins.ts";
import { configuredSecret } from "../src/server/env.ts";
import { changeSecretOfDataKey } from "../src/server/tenancy/data-key.ts";
import { runInOrganization } from "../src/server/tenancy/context.ts";
import { createOrganization } from "../src/server/tenancy/provisioning.ts";
import { listActiveOrganizations, organizationRef, organizations } from "../src/server/tenancy/registry.ts";

const USAGE = `Use one of these commands:
  pnpm org create --name <name> --email <email>
  pnpm org list
  pnpm org verify --email <email>
  pnpm org system-admin [--hours <1 to ${MAX_LINK_HOURS}>]
  pnpm org system-admin --remove --email <email>
  DASH_OLD_SECRET=<old secret> pnpm org change-secret`;

/** This command changes no database. A server with the same DASH_SECRET accepts the link. */
function printSystemAdminLink(hours: number): void {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_LINK_HOURS) throw new Error(USAGE);
  const { url, expiresAt } = newSystemAdminLink(hours);
  console.log(`Open this link. It works one time, until ${expiresAt.toISOString()}. Do not share it:

${url}`);
}

async function create(name: string, email: string): Promise<void> {
  const entry = { by: COMMAND_LINE, action: "create_organization", target: name, detail: email } as const;
  const organization = await audited(entry, () => createOrganization(name));
  console.log(`Created ${organization.name} (${organization.id})`);
  await runInOrganization(organization, () => invitePerson({ email, role: "admin", invitedBy: SYSTEM }));
  console.log(`Invited ${email} as the first admin.`);
}

async function verify(email: string): Promise<void> {
  if (!(await markEmailVerified(email))) throw new Error(`No account has the email ${email}`);
  console.log(`Confirmed ${email}`);
}

async function changeSecret(oldSecret: string): Promise<void> {
  const rows = await (await organizations()).find({ status: { $ne: "deleted" } }).toArray();
  let changed = 0;
  for (const row of rows) {
    const done = await runInOrganization(organizationRef(row), () => changeSecretOfDataKey(oldSecret)).catch(() => {
      throw new Error(`No secret opens the key of ${row.name}. Check DASH_OLD_SECRET and DASH_SECRET.`);
    });
    if (done) changed += 1;
  }
  console.log(`Changed the keys of ${changed} organizations. ${rows.length - changed} needed no change.`);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("This script does not run in production");
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, email: { type: "string" }, remove: { type: "boolean" }, hours: { type: "string" } },
  });
  const email = values.email?.trim().toLowerCase();
  if (positionals[0] === "verify" && email) return verify(email);
  if (positionals[0] === "system-admin") {
    if (!values.remove) return printSystemAdminLink(Number(values.hours ?? LINK_HOURS));
    if (!email) throw new Error(USAGE);
    await audited({ by: COMMAND_LINE, action: "remove_system_admin", target: email }, () => removeSystemAdmin(email));
    console.log(`${email} is not a System Admin now.`);
    return;
  }
  if (positionals[0] === "change-secret") {
    const oldSecret = process.env.DASH_OLD_SECRET?.trim();
    if (!oldSecret || !configuredSecret()) throw new Error("Set DASH_OLD_SECRET to the old secret, and DASH_SECRET to the new one.");
    return changeSecret(oldSecret);
  }
  if (positionals[0] === "list") {
    for (const organization of await listActiveOrganizations()) {
      console.log(`${organization.id}  ${organization.name}`);
    }
    return;
  }
  if (positionals[0] !== "create" || !values.name || !email?.includes("@")) throw new Error(USAGE);
  await create(values.name, email);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
