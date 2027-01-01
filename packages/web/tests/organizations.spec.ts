import { expect, test, type Page } from "@playwright/test";
import { createSession } from "../src/server/auth.ts";
import { closeDb } from "../src/server/db.ts";
import { addMember, createAccount } from "../src/server/tenancy/accounts.ts";
import { createOrganization } from "../src/server/tenancy/provisioning.ts";

test.afterAll(closeDb);

async function newDashboard(page: Page, name: string): Promise<void> {
  const created = await page.evaluate(async (title) => {
    const organization = new URLSearchParams(location.search).get("organization")!.replaceAll('"', "");
    const headers = { "content-type": "application/json", "x-dash-organization-id": organization };
    return (await fetch("/api/dashboards", { method: "POST", headers, body: JSON.stringify({ name: title }) })).status;
  }, name);
  expect(created).toBe(201);
}

test("one person works in two organizations, in two tabs, and switches between them", async ({ context, page }) => {
  const account = await createAccount({ email: "ada@example.com", name: "Ada", password: "correct horse battery", emailVerified: true });
  const [acme, globex] = [await createOrganization("Acme"), await createOrganization("Globex")];
  for (const organization of [acme, globex]) await addMember(organization, account, "admin");
  const token = await createSession(account._id);
  await context.addCookies([{ name: "dash_session", value: token, url: "http://localhost:4173" }]);

  // With two organizations, Dash asks which one to open.
  await page.goto("/dashboards");
  await page.getByText("Acme").click();
  await expect(page).toHaveURL(new RegExp(`organization=.*${acme.id}`));
  await newDashboard(page, "Acme revenue");

  const second = await context.newPage();
  await second.goto(`/dashboards?organization=${globex.id}`);
  await newDashboard(second, "Globex revenue");
  await Promise.all([page.reload(), second.reload()]);
  await expect(page.getByText("Acme revenue")).toBeVisible();
  await expect(second.getByText("Globex revenue")).toBeVisible();
  await expect(page.getByText("Globex revenue")).toHaveCount(0);
  await expect(second.getByText("Acme revenue")).toHaveCount(0);

  await page.getByRole("button", { name: "Account: Ada" }).click();
  await page.getByRole("navigation", { name: "Switch organization" }).getByRole("link", { name: "Globex" }).click();
  await expect(page.getByText("Globex revenue")).toBeVisible();
});
