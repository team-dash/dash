/**
 * Manage organizations from a development computer.
 *
 *   pnpm org create --name Acme --email you@example.com
 *   pnpm org create --name Acme --email you@example.com --existing-account
 *   pnpm org list
 *   pnpm org single
 *
 * `create` makes an organization and its first admin. `single` returns the
 * install in MONGODB_URI to one organization. Stop the server before `single`.
 * This script does not run on a production host.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { closeDb } from "../src/server/db.ts";
import { multiTenancyEnabled } from "../src/server/env.ts";
import { accountOrganizations, addMember, createAccount, findAccountByEmail } from "../src/server/tenancy/accounts.ts";
import { returnToSingleOrganization, tenancyReady } from "../src/server/tenancy/adoption.ts";
import { createOrganization } from "../src/server/tenancy/provisioning.ts";
import { listActiveOrganizations } from "../src/server/tenancy/registry.ts";

const USAGE = "Use: pnpm org create --name <name> --email <email>, pnpm org list, or pnpm org single";

async function create(name: string, email: string, existingAccount: boolean): Promise<void> {
  await tenancyReady();
  let account = await findAccountByEmail(email);
  let password: string | undefined;
  if (account && !existingAccount) {
    // An invitation can create an account for an email that its owner never confirmed.
    const names = (await accountOrganizations(account._id)).map((organization) => organization.name);
    throw new Error(
      `${email} already has an account. Its organizations: ${names.join(", ") || "none"}. ` +
        "Make sure that this person made the account. Then add --existing-account.",
    );
  }
  if (!account) {
    password = randomBytes(12).toString("base64url");
    account = await createAccount({ email, name: email.split("@")[0]!, password });
  }
  const organization = await createOrganization(name);
  await addMember(organization, account, "admin");
  console.log(`Created ${organization.name} (${organization.id})`);
  console.log(`Admin: ${email}`);
  console.log(password ? `Password: ${password}` : "The admin already has an account. Its password did not change.");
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
  if (!multiTenancyEnabled()) throw new Error("DASH_MULTI_TENANCY is off. This server holds one organization.");
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, email: { type: "string" }, "existing-account": { type: "boolean" } },
  });
  if (positionals[0] === "list") {
    await tenancyReady();
    for (const organization of await listActiveOrganizations()) {
      console.log(`${organization.id}  ${organization.name}`);
    }
    return;
  }
  const email = values.email?.trim().toLowerCase();
  if (positionals[0] !== "create" || !values.name || !email?.includes("@")) throw new Error(USAGE);
  await create(values.name, email, values["existing-account"] === true);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
