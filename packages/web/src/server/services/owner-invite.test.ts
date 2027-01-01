import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashOwnerInviteToken, newOwnerInviteToken } from "@dash/cloud";
import { getAuthBootstrap } from "../bootstrap.ts";
import { accounts, createAccount } from "../tenancy/accounts.ts";
import { installEgressGuard } from "../tenancy/egress.ts";
import { TEST_PASSWORD, destroyTenancy, emailedToken, send, useFreshTenancy } from "../tenancy/test-tenancy.ts";
import { withRawDatabase } from "../test-db.ts";
import { storeOwnerInvite } from "./owner-invite.ts";

function claim(token: string, email = "ada@example.com"): Promise<Response> {
  return send("POST", "/api/auth/owner-invite", {}, { token, email, name: "Ada", password: TEST_PASSWORD });
}

async function refusal(response: Response): Promise<[number, string]> {
  return [response.status, ((await response.json()) as { error: { code: string } }).error.code];
}

async function newInvite(lifetime = 60_000): Promise<string> {
  const token = newOwnerInviteToken();
  await storeOwnerInvite(await hashOwnerInviteToken(token), new Date(Date.now() + lifetime).toISOString());
  return token;
}

describe("managed owner invite", () => {
  beforeEach(async () => {
    installEgressGuard();
    await useFreshTenancy();
    process.env.DASH_CLOUD_MANAGED = "true";
  });

  afterEach(async () => {
    delete process.env.DASH_CLOUD_MANAGED;
    await destroyTenancy();
  });

  it("makes one organization and its admin, who confirms the email before the first sign-in", async () => {
    expect(await getAuthBootstrap()).toEqual({ setupNeeded: false, ownerInviteRequired: true, organizationNeeded: false });
    const token = await newInvite();
    expect(await refusal(await claim("wrong-token"))).toEqual([403, "invite_invalid"]);

    // Two people who use the link at the same time do not both become the owner.
    const statuses = (await Promise.all([claim(token), claim(token, "grace@example.com")])).map(({ status }) => status);
    expect(statuses.sort()).toEqual([201, 403]);
    const [owner, ...others] = await (await accounts()).find().toArray();
    expect(others).toEqual([]);
    const login = { email: owner!.email, password: TEST_PASSWORD };
    expect(await refusal(await send("POST", "/api/auth/login", {}, login))).toEqual([403, "email_unverified"]);
    const link = await emailedToken(owner!.email, "/verify-email");
    const verified = await send("POST", "/api/auth/verify-email", {}, { token: link, password: TEST_PASSWORD });
    const cookie = verified.headers.get("set-cookie")!.split(";")[0]!;
    const list = await (await send("GET", "/api/account/organizations", { cookie })).json();
    expect(list).toMatchObject({ organizations: [{ name: "Dash", role: "admin" }] });

    // A confirmed owner stays, also when a person has a new invite.
    expect(await getAuthBootstrap()).toEqual({ setupNeeded: false, ownerInviteRequired: false, organizationNeeded: false });
    expect(await refusal(await claim(await newInvite(), "eve@example.com"))).toEqual([403, "owner_exists"]);
    expect(await (await accounts()).distinct("email")).toEqual([owner!.email]);
  });

  it.each([
    ["used a wrong address", []],
    ["stopped before the organization", ["organizations", "users"]],
    ["stopped before the account", ["accounts"]],
  ])("accepts the invite again after a claim that %s", async (_name, missing) => {
    const token = await newInvite();
    expect((await claim(token, "wrong@example.com")).status).toBe(201);
    await withRawDatabase(async (db) => {
      for (const name of missing) await db.collection(name).deleteMany({});
      const usedAt = new Date(Date.now() - 61_000).toISOString();
      await db.collection<{ _id: string }>("cloud_instance").updateOne({ _id: "owner_invite" }, { $set: { usedAt } });
    });
    expect((await claim(token)).status).toBe(201);
    await withRawDatabase(async (db) => {
      expect(await db.collection("accounts").distinct("email")).toEqual(["ada@example.com"]);
      expect(await db.collection("users").distinct("email")).toEqual(["ada@example.com"]);
      expect(await db.collection("organizations").countDocuments()).toBe(1);
    });
  });

  it("does not take a System Admin for the owner, but keeps an owner who gets that role", async () => {
    const input = { name: "Sys", password: TEST_PASSWORD, emailVerified: true };
    const { _id } = await createAccount({ ...input, email: "sys@example.com" });
    const system = { $set: { systemAdmin: true as const } };
    await (await accounts()).updateOne({ _id }, system);
    expect((await claim(await newInvite())).status).toBe(201);
    expect(await (await accounts()).distinct("email")).toEqual(["ada@example.com", "sys@example.com"]);

    // An open invite would let a different person take the organization.
    const confirmed = { $set: { ...system.$set, emailVerifiedAt: new Date().toISOString() } };
    await (await accounts()).updateOne({ email: "ada@example.com" }, confirmed);
    expect(await refusal(await claim(await newInvite(), "eve@example.com"))).toEqual([403, "owner_exists"]);
  });

  it("refuses an expired invite", async () => {
    expect(await refusal(await claim(await newInvite(-1000)))).toEqual([403, "invite_expired"]);
    expect(await (await accounts()).countDocuments()).toBe(0);
  });
});
