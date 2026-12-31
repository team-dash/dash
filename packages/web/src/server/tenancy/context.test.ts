import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { claimOrganizationDatabases, dashboards, getDataDb, getDb, users } from "../db.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { OrganizationContextError, runInOrganization, type OrganizationRef } from "./context.ts";

function organization(name: string): OrganizationRef {
  const id = randomBytes(8).toString("hex");
  return { id, name, settingsDatabase: `dash_app_o_${id}`, dataDatabase: `dash_app_d_${id}` };
}

describe("organization context", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
    process.env.DASH_MULTI_TENANCY = "true";
  });

  afterEach(async () => {
    await destroyAppDatabase();
    process.env.DASH_MULTI_TENANCY = "false";
  });

  it("refuses app state access with no organization", async () => {
    await expect(getDb()).rejects.toBeInstanceOf(OrganizationContextError);
    await expect(getDataDb()).rejects.toBeInstanceOf(OrganizationContextError);
    await expect(users()).rejects.toBeInstanceOf(OrganizationContextError);
    await expect(dashboards()).rejects.toBeInstanceOf(OrganizationContextError);
  });

  it("keeps interleaved work of two organizations in the correct databases", async () => {
    const both = [organization("One"), organization("Two")];
    const write = (target: OrganizationRef, index: number) =>
      runInOrganization(target, async () => {
        await new Promise((resolve) => setTimeout(resolve, index % 3));
        const [settings, data] = [await getDb(), await getDataDb()];
        await settings.collection<{ _id: string }>("workspaces").insertOne({ _id: `${target.name}-${index}` });
        await new Promise((resolve) => setTimeout(resolve, (index * 7) % 5));
        await data.collection<{ _id: string }>("dashboards").insertOne({ _id: `${target.name}-${index}` });
      });
    await Promise.all(both.map(claimOrganizationDatabases));
    await Promise.all(Array.from({ length: 20 }, (_, index) => write(both[index % 2]!, index)));

    for (const target of both) {
      const [workspaceIds, dashboardIds, settingsName, dataName] = await runInOrganization(target, async () => [
        await (await getDb()).collection("workspaces").distinct("_id"),
        await (await getDataDb()).collection("dashboards").distinct("_id"),
        (await getDb()).databaseName,
        (await getDataDb()).databaseName,
      ]);
      expect([settingsName, dataName]).toEqual([target.settingsDatabase, target.dataDatabase]);
      for (const ids of [workspaceIds, dashboardIds]) {
        expect(ids).toHaveLength(10);
        expect((ids as unknown as string[]).every((id) => id.startsWith(`${target.name}-`))).toBe(true);
      }
    }
  });
});
