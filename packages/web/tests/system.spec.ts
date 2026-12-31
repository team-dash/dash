import { expect, test, type Page } from "@playwright/test";
import { newSystemAdminLink } from "../src/server/system/admins.ts";

const PASSWORD = "system password";

async function change(page: Page, organization: string, title: string, button: string): Promise<void> {
  await page.getByRole("combobox", { name: `Change ${organization}` }).click();
  await page.getByRole("option", { name: title }).click();
  const dialog = page.getByRole("dialog", { name: title });
  await dialog.getByLabel("Your password").fill(PASSWORD);
  await dialog.getByRole("button", { name: button }).click();
}

test("a System Admin creates, suspends, resumes, and deletes an organization", async ({ page }) => {
  await page.goto(`/system${new URL(newSystemAdminLink().url).hash}`);
  await page.getByLabel("Name").fill("Sys");
  await page.getByLabel("Email").fill("sys@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByRole("button", { name: "Create an organization" }).click();
  const dialog = page.getByRole("dialog", { name: "Create an organization" });
  await dialog.getByLabel("Name").fill("Initech");
  await dialog.getByLabel("Email of the first admin").fill("bill@example.com");
  await dialog.getByLabel("Your password").fill("wrong password");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("The password is not correct");
  await dialog.getByLabel("Your password").fill(PASSWORD);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("status")).toContainText("sent the invitation");

  const row = page.getByRole("row", { name: /Initech/ }).first();
  await change(page, "Initech", "Suspend Initech", "Suspend");
  await expect(row).toContainText("Suspended");
  await change(page, "Initech", "Resume Initech", "Resume");
  await expect(row).toContainText("Active");

  await change(page, "Initech", "Join Initech", "Join");
  await page.getByRole("link", { name: "Initech" }).click();
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toContainText("Initech");
  await page.getByRole("link", { name: "Members" }).click();
  await expect(page.getByRole("cell", { name: "Joined as an admin" })).toBeVisible();
  await page.getByRole("button", { name: "Account: Sys" }).click();
  await page.getByRole("link", { name: "Manage this server" }).click();

  // The link does not work again, and a reload keeps the session.
  await page.reload();
  await expect(row).toContainText("Active");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill("sys@example.com");
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();

  await page.getByRole("combobox", { name: "Change Initech" }).click();
  await page.getByRole("option", { name: "Delete Initech" }).click();
  await page.getByLabel("Type Initech to continue").fill("Initech");
  await page.getByLabel("Your password").fill(PASSWORD);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toContainText("Deletion");
  await expect(page.getByRole("cell", { name: "delete organization" })).toBeVisible();
});
