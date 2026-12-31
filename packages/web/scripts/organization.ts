/**
 * Create an organization and its first admin on a development computer.
 *
 *   pnpm org create --name Acme --email you@example.com
 *   pnpm org list
 *
 * This script does not run in production. There, an operator creates an organization.
 */
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { closeDb } from "../src/server/db.ts";
import { multiTenancyEnabled } from "../src/server/env.ts";
import { addMember, createAccount, findAccountByEmail } from "../src/server/tenancy/accounts.ts";
import { createOrganization, listActiveOrganizations } from "../src/server/tenancy/registry.ts";

const USAGE = "Use: pnpm org create --name <name> --email <email>, or pnpm org list";

async function create(name: string, email: string): Promise<void> {
  let account = await findAccountByEmail(email);
  let password: string | undefined;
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
  if (!multiTenancyEnabled()) throw new Error("DASH_MULTI_TENANCY is off. This server holds one organization.");
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { name: { type: "string" }, email: { type: "string" } },
  });
  if (positionals[0] === "list") {
    for (const organization of await listActiveOrganizations()) {
      console.log(`${organization.id}  ${organization.name}`);
    }
    return;
  }
  const email = values.email?.trim().toLowerCase();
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
