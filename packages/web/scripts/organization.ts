/**
 * Manage organizations from a development computer.
 *
 *   pnpm org create --name Acme --email you@example.com
 *   pnpm org list
 *   pnpm org verify --email you@example.com
 *   pnpm org operator [--hours 24]
 *   pnpm org operator --remove --email you@example.com
 *
 * `create` makes an organization and sends an invitation to its first admin.
 * With no email settings, the invitation appears in the terminal. `verify`
 * marks the address of one account as confirmed. `operator` prints a one-time
 * link for a new operator. It needs the DASH_SECRET and the DASH_PUBLIC_URL of
 * the server, and no database.
 * This script does not run on a production host.
 */
import { parseArgs } from "node:util";
import { markEmailVerified } from "../src/server/account-email.ts";
import { closeDb } from "../src/server/db.ts";
import { OPERATOR, invitePerson } from "../src/server/services/members.ts";
import { COMMAND_LINE, audited } from "../src/server/operator/audit.ts";
import { LINK_HOURS, MAX_LINK_HOURS, newOperatorLink, removeOperator } from "../src/server/operator/operators.ts";
import { runInOrganization } from "../src/server/tenancy/context.ts";
import { createOrganization } from "../src/server/tenancy/provisioning.ts";
import { listActiveOrganizations } from "../src/server/tenancy/registry.ts";

const USAGE = `Use one of these commands:
  pnpm org create --name <name> --email <email>
  pnpm org list
  pnpm org verify --email <email>
  pnpm org operator [--hours <1 to ${MAX_LINK_HOURS}>]
  pnpm org operator --remove --email <email>`;

/** This command changes no database. A server with the same DASH_SECRET accepts the link. */
function printOperatorLink(hours: number): void {
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_LINK_HOURS) throw new Error(USAGE);
  const { url, expiresAt } = newOperatorLink(hours);
  console.log(`Open this link. It works one time, until ${expiresAt.toISOString()}. Do not share it:

${url}`);
}

async function create(name: string, email: string): Promise<void> {
  const entry = { operator: COMMAND_LINE, action: "create_organization", target: name, detail: email } as const;
  const organization = await audited(entry, () => createOrganization(name));
  console.log(`Created ${organization.name} (${organization.id})`);
  await runInOrganization(organization, () => invitePerson({ email, role: "admin", invitedBy: OPERATOR }));
  console.log(`Invited ${email} as the first admin.`);
}

async function verify(email: string): Promise<void> {
  if (!(await markEmailVerified(email))) throw new Error(`No account has the email ${email}`);
  console.log(`Confirmed ${email}`);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("This script does not run in production");
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, email: { type: "string" }, remove: { type: "boolean" }, hours: { type: "string" } },
  });
  const email = values.email?.trim().toLowerCase();
  if (positionals[0] === "verify" && email) return verify(email);
  if (positionals[0] === "operator") {
    if (!values.remove) return printOperatorLink(Number(values.hours ?? LINK_HOURS));
    if (!email || !(await removeOperator(email))) throw new Error("No operator has this email");
    console.log(`Removed the operator ${email}`);
    return;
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
