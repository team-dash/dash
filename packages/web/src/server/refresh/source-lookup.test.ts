import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../auth.ts";
import { dataSourceAccessForDataset } from "../services/data-sources.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { sanitizeRefreshMessage } from "./failure.ts";
import { refreshSourceLookupDetail, storedLookupIdText } from "./source-lookup.ts";

describe("refresh source lookup detail", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
  });
  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("keeps the lookup miss text after the sanitizer", async () => {
    const admin = await createUser({
      email: "lookup-sanitize@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const access = await dataSourceAccessForDataset({ workspaceId, createdBy: admin.id });
    expect(access).toBeTruthy();
    const sourceId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
    const detail = await refreshSourceLookupDetail({
      access: access!,
      createdBy: admin.id,
      sourceId,
      field: "sources dataSourceId",
    });
    expect(detail).toContain(`id ${sourceId}`);
    expect(detail).toContain("type string");
    expect(detail).toContain("field sources dataSourceId");
    expect(detail).toContain("owner found yes");
    expect(detail).toContain("document missing");
    expect(detail).toContain(`scopes dataset ${workspaceId}`);
    expect(detail).toContain(`personal personal:${admin.id}`);
    expect(detail).toContain("unowned yes");
    expect(detail).toContain("sample none");
    expect(detail.length).toBeLessThanOrEqual(360);
    expect(sanitizeRefreshMessage(detail)).toBe(detail);
    expect(sanitizeRefreshMessage("Data source not found field sources.dataSourceId")).toContain("[removed]");
    expect(storedLookupIdText(sourceId)).toBe(sourceId);
  });
});
