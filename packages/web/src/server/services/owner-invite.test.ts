import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashOwnerInviteToken, newOwnerInviteToken } from "@dash/cloud";
import { countUsers } from "../auth.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { getAuthBootstrap } from "../bootstrap.ts";
import { RegistrationDeniedError, registerAccount, registrationPolicy } from "./account-policy.ts";
import { claimOwnerInvite, OwnerInviteError, storeOwnerInvite } from "./owner-invite.ts";

describe("managed owner invite", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("keeps public first-admin registration when the instance is not managed", async () => {
    expect(await registrationPolicy("ada@example.com")).toEqual({ userCount: 0 });
    const user = await registerAccount({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
    });
    expect(user.role).toBe("admin");
  });

  it("closes public first-admin registration on a managed instance", async () => {
    process.env.DASH_CLOUD_MANAGED = "true";
    await expect(registrationPolicy("ada@example.com")).resolves.toMatchObject({
      userCount: 0,
      denial: { code: "managed_owner_required" },
    });
    await expect(
      registerAccount({ email: "ada@example.com", name: "Ada", password: "password123" }),
    ).rejects.toBeInstanceOf(RegistrationDeniedError);
    expect(await countUsers()).toBe(0);
    expect(await getAuthBootstrap()).toMatchObject({
      needsSetup: false,
      ownerInviteRequired: true,
    });
  });

  it("accepts one valid invite and rejects reuse, expiry, and a wrong token", async () => {
    process.env.DASH_CLOUD_MANAGED = "true";
    const token = newOwnerInviteToken();
    const expires = new Date(Date.now() + 60_000).toISOString();
    await storeOwnerInvite(await hashOwnerInviteToken(token), expires);

    await expect(
      claimOwnerInvite({
        token: "wrong-token",
        email: "ada@example.com",
        name: "Ada",
        password: "password123",
      }),
    ).rejects.toMatchObject({ code: "invite_invalid" });

    const owner = await claimOwnerInvite({
      token,
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
    });
    expect(owner.role).toBe("admin");

    await expect(
      claimOwnerInvite({
        token,
        email: "grace@example.com",
        name: "Grace",
        password: "password123",
      }),
    ).rejects.toBeInstanceOf(OwnerInviteError);

    await destroyAppDatabase();
    await useFreshAppDatabase();
    process.env.DASH_CLOUD_MANAGED = "true";
    const expired = newOwnerInviteToken();
    await storeOwnerInvite(
      await hashOwnerInviteToken(expired),
      new Date(Date.now() - 1000).toISOString(),
    );
    await expect(
      claimOwnerInvite({
        token: expired,
        email: "ada@example.com",
        name: "Ada",
        password: "password123",
      }),
    ).rejects.toMatchObject({ code: "invite_expired" });
    expect(await countUsers()).toBe(0);
  });
});
