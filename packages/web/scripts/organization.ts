/**
 * Manage organizations from a development computer.
 *
 *   pnpm org create --name Acme --email you@example.com
 *   pnpm org list
 *   pnpm org verify --email you@example.com
 *   pnpm org single
 *
 * `create` makes an organization and sends an invitation to its first admin.
 * With no email settings, the invitation appears in the terminal. `verify`
 * marks the address of one account as confirmed. `single` returns the install
 * in MONGODB_URI to one organization. Stop the server before `single`.
 * This script does not run on a production host.
 */
import { parseArgs } from "node:util";
import { markEmailVerified } from "../src/server/account-email.ts";
import { closeDb } from "../src/server/db.ts";
import { multiTenancyEnabled } from "../src/server/env.ts";
import { OPERATOR, invitePerson } from "../src/server/services/members.ts";
import { returnToSingleOrganization, tenancyReady } from "../src/server/tenancy/adoption.ts";
import { runInOrganization } from "../src/server/tenancy/context.ts";
import { createOrganization } from "../src/server/tenancy/provisioning.ts";
import { listActiveOrganizations } from "../src/server/tenancy/registry.ts";

const USAGE =
  "Use: pnpm org create --name <name> --email <email>, pnpm org list, pnpm org verify --email <email>, or pnpm org single";

async function create(name: string, email: string): Promise<void> {
  const organization = await createOrganization(name);
  console.log(`Created ${organization.name} (${organization.id})`);
  await runInOrganization(organization, () => invitePerson({ email, role: "admin", invitedBy: OPERATOR }));
  console.log(`Invited ${email} as the first admin.`);
}

async function verify(email: string): Promise<void> {
  await tenancyReady();
  if (!(await markEmailVerified(email))) throw new Error(`No account has the email ${email}`);
  console.log(`Confirmed ${email}`);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") throw new Error("This script does not run in production");
  if (process.argv[2] === "single") {
    // The flag can already be false when the person runs this command.
    process.env.DASH_MULTI_TENANCY = "true";
    const main = await returnToSingleOrganization();
    console.log(`This install now holds only ${main.name}. Set DASH_MULTI_TENANCY=false before you start Dash.`);
    return;
  }
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, email: { type: "string" } },
  });
  const email = values.email?.trim().toLowerCase();
  if (positionals[0] === "verify" && email) return verify(email);
  if (!multiTenancyEnabled()) throw new Error("DASH_MULTI_TENANCY is off. This server holds one organization.");
  if (positionals[0] === "list") {
    await tenancyReady();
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
