import { expect, test } from "@playwright/test";
import { SYSTEM_ADMIN } from "./system-admin.ts";

test("a new server asks for the setup token and then creates the first System Admin", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Setup token").fill("not the token");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toHaveText("The setup token is not correct.");
  await page.getByLabel("Setup token").fill(process.env.SETUP_TOKEN!);
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByLabel("First name").fill("Sys");
  await page.getByLabel("Last name").fill("Admin");
  await page.getByLabel("Email").fill(SYSTEM_ADMIN.email);
  await page.getByLabel("Password").fill(SYSTEM_ADMIN.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("button", { name: "Create an organization" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Sys Admin" })).toBeVisible();
});
