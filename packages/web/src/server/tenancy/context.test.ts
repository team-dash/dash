import { expect, it } from "vitest";
import { dashboards, users } from "../db.ts";
import { OrganizationContextError } from "./context.ts";

it("refuses the documents of an organization when the code names no organization", async () => {
  await expect(users()).rejects.toBeInstanceOf(OrganizationContextError);
  await expect(dashboards()).rejects.toBeInstanceOf(OrganizationContextError);
});
