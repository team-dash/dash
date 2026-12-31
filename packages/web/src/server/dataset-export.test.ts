import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, issueApiToken } from "./auth.ts";
import { destroyAppDatabase } from "./test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "./test-organization.ts";
import { createDataSource } from "./services/data-sources.ts";
import { importMergedDataset, readDatasetRows } from "./services/datasets.ts";
import { ensurePersonalWorkspace, createWorkspace, setWorkspaceMember } from "./services/workspaces.ts";
import { Route as DatasetIndex } from "../routes/api/datasets.index.ts";
import { Route as DatasetExport } from "../routes/api/datasets.$id.export.ts";
import { Route as Preference } from "../routes/api/workspaces.$id.export-preference.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: { id?: string } }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

async function call(
  route: RouteHandlers,
  method: string,
  session: string | undefined,
  options: { id?: string; workspaceId?: string; body?: unknown; token?: string } = {},
) {
  const headers = new Headers({ "content-type": "application/json" });
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  else if (session) headers.set("cookie", `dash_session=${session}`);
  if (options.workspaceId) headers.set("x-dash-workspace-id", options.workspaceId);
  const request = new Request("http://localhost/api", {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: { id: options.id ?? "" } });
}

describe("dataset export", () => {
  beforeEach(async () => {
    await useFreshOrganization();
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("lists a workspace dataset and refuses replace without confirmation", async () => {
    const user = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const session = await createSession(user.id);
    const workspaceId = await ensurePersonalWorkspace(user.id);
    const orders = await importMergedDataset({
      workspaceId,
      createdBy: user.id,
      origin: "http://localhost",
      payload: {
        name: "Quarterly Orders",
        description: "Merged orders",
        schema: [{ name: "id", type: "integer", nullable: false }],
        rows: [{ id: 1 }],
      },
    });
    const merged = await importMergedDataset({
      workspaceId,
      createdBy: user.id,
      origin: "http://localhost",
      payload: {
        name: "Merged",
        schema: [
          { name: "amount", type: "number", nullable: true },
          { name: "label", type: "string", nullable: false },
        ],
        rows: [{ amount: 1.5, label: "Ada" }],
      },
    });

    expect((await call(DatasetIndex, "GET", undefined, { workspaceId })).status).toBe(401);
    const listed = await call(DatasetIndex, "GET", session, { workspaceId });
    expect(listed.status).toBe(200);
    const payload = await listed.json();
    const listedOrders = payload.datasets.find((row: { id: string }) => row.id === orders.id);
    expect(payload.datasets).toHaveLength(2);
    expect(listedOrders.schema).toEqual([{ name: "id", type: "integer", nullable: false }]);
    expect(listedOrders.rowCount).toBe(1);
    expect(await readDatasetRows({ userId: user.id, workspaceId, canEdit: true, canManage: true }, merged.id)).toEqual([{ amount: 1.5, label: "Ada" }]);

    const stored = await call(DatasetExport, "POST", session, {
      id: merged.id,
      workspaceId,
      body: { mode: "create" },
    });
    expect(stored.status).toBe(400);
    expect((await stored.json()).message).toMatch(/destination data source/);

    const missing = await call(DatasetExport, "POST", session, {
      id: "missing",
      workspaceId,
      body: { mode: "replace", confirmReplace: false },
    });
    expect(missing.status).toBe(404);

    const noDestination = await call(DatasetExport, "POST", session, {
      id: orders.id,
      workspaceId,
      body: { mode: "replace" },
    });
    expect(noDestination.status).toBe(400);
    const noDestinationBody = await noDestination.json();
    expect(noDestinationBody.rowsWritten).toBe(0);
    expect(noDestinationBody.replaced).toBe(false);
    expect(noDestinationBody.message).toMatch(/destination data source/);
  });

  it("uses the preferred provider and reports an unsupported adapter", async () => {
    const user = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const session = await createSession(user.id);
    const workspaceId = await ensurePersonalWorkspace(user.id);
    const stripe = await createDataSource({
      name: "Billing",
      description: "",
      config: { kind: "stripe", apiKey: "sk_test_example" },
      createdBy: user.id,
    });
    const orders = await importMergedDataset({
      workspaceId,
      createdBy: user.id,
      origin: "http://localhost",
      payload: {
        name: "Orders",
        schema: [{ name: "id", type: "integer", nullable: false }],
        rows: [{ id: 1 }],
      },
    });

    const token = await issueApiToken({
      userId: user.id,
      workspaceId,
      name: "script",
      scopes: ["read", "write"],
      expiresAt: null,
    });
    expect(
      (await call(Preference, "PUT", undefined, { id: workspaceId, token: token.token, body: null })).status,
    ).toBe(403);

    const mismatch = await call(Preference, "PUT", session, {
      id: workspaceId,
      body: { dataSourceId: stripe.id, provider: "postgres", targetName: "{name}" },
    });
    expect(mismatch.status).toBe(400);

    const badTarget = await call(Preference, "PUT", session, {
      id: workspaceId,
      body: { dataSourceId: stripe.id, provider: "stripe", targetName: "{name}.{name}" },
    });
    expect(badTarget.status).toBe(400);

    const saved = await call(Preference, "PUT", session, {
      id: workspaceId,
      body: { dataSourceId: stripe.id, provider: "stripe", targetName: "exports.{name}" },
    });
    expect(saved.status).toBe(200);
    expect((await (await call(Preference, "GET", session, { id: workspaceId })).json()).preference).toMatchObject({
      dataSourceId: stripe.id,
      provider: "stripe",
      targetName: "exports.{name}",
    });

    const replace = await call(DatasetExport, "POST", session, {
      id: orders.id,
      workspaceId,
      body: { mode: "replace", confirmReplace: false },
    });
    expect(replace.status).toBe(409);
    const replaceBody = await replace.json();
    expect(replaceBody.code).toBe("export_confirmation");
    expect(replaceBody.rowsWritten).toBe(0);
    expect(replaceBody.replaced).toBe(false);
    expect(replaceBody.mode).toBe("replace");
    expect(replaceBody.destination).toMatchObject({ provider: "stripe", name: "Billing" });
    expect(replaceBody.table).toBe("exports.orders");
    expect(replaceBody.message).toMatch(/only after the user agrees/);

    const unsupported = await call(DatasetExport, "POST", session, {
      id: orders.id,
      workspaceId,
      body: {},
    });
    expect(unsupported.status).toBe(422);
    const unsupportedBody = await unsupported.json();
    expect(unsupportedBody.mode).toBe("create");
    expect(unsupportedBody.rowsWritten).toBe(0);
    expect(unsupportedBody.destination).toMatchObject({ provider: "stripe", name: "Billing" });
    expect(unsupportedBody.table).toBe("exports.orders");
    expect(unsupportedBody.message).toMatch(/Stripe is read-only/);

    const override = await call(DatasetExport, "POST", session, {
      id: orders.id,
      workspaceId,
      body: { mode: "create", dataSourceId: "missing-source", targetName: "orders" },
    });
    expect(override.status).toBe(404);

    const cleared = await call(Preference, "PUT", session, { id: workspaceId, body: null });
    expect((await cleared.json()).preference).toBeNull();
  });

  it("blocks a viewer from export", async () => {
    const admin = await createUser({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const viewer = await createUser({
      email: "view@example.com",
      name: "Viewer",
      password: "password123",
      role: "member",
    });
    const workspace = await createWorkspace(admin, "Shared");
    await setWorkspaceMember(admin, workspace.id, viewer.id, "viewer");
    const shared = await importMergedDataset({
      workspaceId: workspace.id,
      createdBy: admin.id,
      origin: "http://localhost",
      payload: {
        name: "Shared",
        schema: [{ name: "id", type: "integer", nullable: false }],
        rows: [{ id: 1 }],
      },
    });
    const session = await createSession(viewer.id);
    const response = await call(DatasetExport, "POST", session, {
      id: shared.id,
      workspaceId: workspace.id,
      body: { mode: "create", confirmReplace: false },
    });
    expect(response.status).toBe(403);
  });

  it("shares the workspace destination with each member of the workspace", async () => {
    const admin = await createUser({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const editor = await createUser({
      email: "edit@example.com",
      name: "Editor",
      password: "password123",
      role: "member",
    });
    const outsider = await createUser({
      email: "out@example.com",
      name: "Outsider",
      password: "password123",
      role: "member",
    });
    const workspace = await createWorkspace(admin, "Shared");
    await setWorkspaceMember(admin, workspace.id, editor.id, "editor");
    const stripe = await createDataSource({
      name: "Billing",
      description: "",
      config: { kind: "stripe", apiKey: "sk_test_example" },
      createdBy: admin.id,
      workspaceId: workspace.id,
    });
    const shared = await importMergedDataset({
      workspaceId: workspace.id,
      createdBy: admin.id,
      origin: "http://localhost",
      payload: {
        name: "Orders",
        schema: [{ name: "id", type: "integer", nullable: false }],
        rows: [{ id: 1 }],
      },
    });
    const adminSession = await createSession(admin.id);
    const editorSession = await createSession(editor.id);
    const outsiderSession = await createSession(outsider.id);
    const destination = { dataSourceId: stripe.id, provider: "stripe", targetName: "exports.{name}" };

    const saved = await call(Preference, "PUT", adminSession, { id: workspace.id, body: destination });
    expect(saved.status).toBe(200);

    const read = await call(Preference, "GET", editorSession, { id: workspace.id });
    expect((await read.json()).preference).toMatchObject(destination);
    expect((await call(Preference, "PUT", editorSession, { id: workspace.id, body: null })).status).toBe(403);
    expect((await call(Preference, "GET", outsiderSession, { id: workspace.id })).status).toBe(404);
    const personal = await ensurePersonalWorkspace(editor.id);
    expect((await (await call(Preference, "GET", editorSession, { id: personal })).json()).preference).toBeNull();

    // The editor saved no destination. The export uses the destination of the workspace.
    const exported = await call(DatasetExport, "POST", editorSession, {
      id: shared.id,
      workspaceId: workspace.id,
      body: {},
    });
    expect(exported.status).toBe(422);
    const report = await exported.json();
    expect(report.destination).toMatchObject({ provider: "stripe", name: "Billing" });
    expect(report.table).toBe("exports.orders");
  });
});
