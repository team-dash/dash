import { describe, expect, it } from "vitest";
import { activeInstanceIdForHostname, instanceForOrganization } from "./access.ts";
import { CloudflareContainersProvider, RecordedContainerRuntime } from "./cloudflare-provider.ts";
import {
  instanceSlugFromHost,
  isAllowedInstanceSlug,
  normalizeHostname,
  slugFromDisplayName,
} from "./hostname.ts";
import { hashOwnerInviteToken, newOwnerInviteToken, ownerInviteHashesEqual } from "./invite.ts";
import { MemoryComputeProvider } from "./memory-provider.ts";
import {
  CloudInstancesDisabledError,
  provisionInstance,
  releaseInstanceHostname,
} from "./provision.ts";
import { HostnameTakenError, MemoryInstanceRegistry } from "./registry.ts";
import { routeHostname } from "./routing.ts";
import { cloudGatewayEnabled, cloudGatewayPathEnabled, cloudInstancesEnabled } from "./switch.ts";

const baseDomain = "example.test";

function provisionInput(overrides: Record<string, string | undefined> = {}) {
  return {
    switchValue: "true",
    organizationId: "org_a",
    displayName: "Acme",
    slug: "acme",
    baseDomain,
    ...overrides,
  };
}

describe("cloud instance switch", () => {
  it("stays off unless the value is true", () => {
    expect(cloudInstancesEnabled(undefined)).toBe(false);
    expect(cloudInstancesEnabled("")).toBe(false);
    expect(cloudInstancesEnabled("false")).toBe(false);
    expect(cloudInstancesEnabled("TRUE")).toBe(true);
  });

  it("keeps the gateway off unless both switches are true", () => {
    expect(cloudGatewayEnabled(undefined)).toBe(false);
    expect(cloudGatewayEnabled("true")).toBe(true);
    expect(cloudGatewayPathEnabled("true", undefined)).toBe(false);
    expect(cloudGatewayPathEnabled(undefined, "true")).toBe(false);
    expect(cloudGatewayPathEnabled("true", "true")).toBe(true);
  });
});

describe("hostname rules", () => {
  it("strips case, port, and a trailing dot", () => {
    expect(normalizeHostname("Acme.Example.COM:443")).toBe("acme.example.com");
    expect(normalizeHostname("acme.example.com.")).toBe("acme.example.com");
  });

  it("accepts only a slug under the configured base domain", () => {
    expect(instanceSlugFromHost("acme.example.test", baseDomain)).toBe("acme");
    expect(instanceSlugFromHost("acme.customer.test", baseDomain)).toBeUndefined();
    expect(instanceSlugFromHost("www.example.test", baseDomain)).toBeUndefined();
    expect(instanceSlugFromHost("a.b.example.test", baseDomain)).toBeUndefined();
    expect(isAllowedInstanceSlug("acme")).toBe(true);
    expect(isAllowedInstanceSlug("api")).toBe(false);
    expect(isAllowedInstanceSlug("Bad_Slug")).toBe(false);
    expect(slugFromDisplayName("Acme Corp")).toBe("acme-corp");
  });
});

describe("hostname routing", () => {
  it("keeps the current instance when the switch is off", async () => {
    let lookups = 0;
    const decision = await routeHostname({
      switchValue: undefined,
      hostHeader: "other.example.test",
      baseDomain,
      defaultInstanceId: "dev",
      lookup: async () => {
        lookups += 1;
        return "other";
      },
    });
    expect(decision).toEqual({ ok: true, instanceId: "dev" });
    expect(lookups).toBe(0);
  });

  it("maps a known host under the base domain to the stored instance id", async () => {
    const decision = await routeHostname({
      switchValue: "true",
      hostHeader: "Acme.Example.Test:443",
      baseDomain,
      defaultInstanceId: "dev",
      lookup: async (hostname) => (hostname === "acme.example.test" ? "inst_a" : undefined),
    });
    expect(decision).toEqual({ ok: true, instanceId: "inst_a" });
  });

  it("does not resolve a custom domain or fall through for an unknown host", async () => {
    const custom = await routeHostname({
      switchValue: "true",
      hostHeader: "acme.customer.test",
      baseDomain,
      defaultInstanceId: "dev",
      lookup: async () => "inst_a",
    });
    expect(custom).toMatchObject({ ok: false, status: 404, code: "unknown_host" });
    const missing = await routeHostname({
      switchValue: "true",
      hostHeader: "missing.example.test",
      baseDomain,
      defaultInstanceId: "dev",
      lookup: async () => undefined,
    });
    expect(missing).toMatchObject({ ok: false, status: 404, code: "unknown_host" });
  });
});

describe("owner invite token", () => {
  it("stores a hash that matches only the same token", async () => {
    const token = newOwnerInviteToken();
    const hash = await hashOwnerInviteToken(token);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(token);
    expect(ownerInviteHashesEqual(hash, await hashOwnerInviteToken(token))).toBe(true);
    expect(ownerInviteHashesEqual(hash, await hashOwnerInviteToken("other"))).toBe(false);
  });
});

describe("provision workflow", () => {
  it("refuses to provision when the switch is off", async () => {
    const registry = new MemoryInstanceRegistry();
    await expect(
      provisionInstance(provisionInput({ switchValue: undefined }), {
        registry,
        runs: registry,
        provider: new MemoryComputeProvider(),
      }),
    ).rejects.toBeInstanceOf(CloudInstancesDisabledError);
    expect(registry.instances.size).toBe(0);
  });

  it("creates an immutable id, reserves the host, and issues one invite", async () => {
    const registry = new MemoryInstanceRegistry();
    const provider = new MemoryComputeProvider();
    const first = await provisionInstance(provisionInput(), {
      registry,
      runs: registry,
      provider,
    });
    expect(first.instance.instanceId).toMatch(/^[a-f0-9]{32}$/);
    expect(first.instance.hostname).toBe("acme.example.test");
    expect(first.instance.organizationId).toBe("org_a");
    expect(first.instance.observedStatus).toBe("active");
    expect(first.ownerInviteToken).toBeTruthy();
    expect(first.instance.ownerInviteHash).toBe(
      await hashOwnerInviteToken(first.ownerInviteToken ?? ""),
    );
    expect(JSON.stringify(first.instance)).not.toContain(first.ownerInviteToken);

    const retry = await provisionInstance(provisionInput(), {
      registry,
      runs: registry,
      provider,
    });
    expect(retry.instance.instanceId).toBe(first.instance.instanceId);
    expect(retry.ownerInviteToken).toBeNull();
    expect(registry.instances.size).toBe(1);
  });

  it("rejects a reserved slug and a hostname that another organization holds", async () => {
    const registry = new MemoryInstanceRegistry();
    const provider = new MemoryComputeProvider();
    await expect(
      provisionInstance(provisionInput({ slug: "www" }), {
        registry,
        runs: registry,
        provider,
      }),
    ).rejects.toMatchObject({ code: "invalid_slug" });
    await provisionInstance(provisionInput(), { registry, runs: registry, provider });
    await expect(
      provisionInstance(provisionInput({ organizationId: "org_b", displayName: "Other" }), {
        registry,
        runs: registry,
        provider,
      }),
    ).rejects.toBeInstanceOf(HostnameTakenError);
  });

  it("does not reuse a hostname after release", async () => {
    const registry = new MemoryInstanceRegistry();
    const provider = new MemoryComputeProvider();
    const created = await provisionInstance(provisionInput(), {
      registry,
      runs: registry,
      provider,
    });
    await releaseInstanceHostname(registry, "org_a", created.instance.instanceId);
    expect(await activeInstanceIdForHostname(registry, "acme.example.test")).toBeUndefined();
    await expect(
      provisionInstance(provisionInput({ organizationId: "org_b", displayName: "Other" }), {
        registry,
        runs: registry,
        provider,
      }),
    ).rejects.toBeInstanceOf(HostnameTakenError);
  });

  it("compensates a failed health check and keeps the hostname reserved", async () => {
    const registry = new MemoryInstanceRegistry();
    const provider = new MemoryComputeProvider();
    provider.failHealth = true;
    await expect(
      provisionInstance(provisionInput(), {
        registry,
        runs: registry,
        provider,
        retries: 1,
      }),
    ).rejects.toMatchObject({ code: "unhealthy" });
    const failed = await registry.getByHostname("acme.example.test");
    expect(failed?.observedStatus).toBe("failed");
    expect(provider.instances.get(failed?.instanceId ?? "")?.running).toBe(false);
    await expect(
      provisionInstance(provisionInput({ organizationId: "org_b", displayName: "Other" }), {
        registry,
        runs: registry,
        provider,
      }),
    ).rejects.toBeInstanceOf(HostnameTakenError);

    provider.failHealth = false;
    const resumed = await provisionInstance(provisionInput(), {
      registry,
      runs: registry,
      provider,
    });
    expect(resumed.instance.instanceId).toBe(failed?.instanceId);
    expect(resumed.instance.observedStatus).toBe("active");
    expect(resumed.ownerInviteToken).toBeTruthy();
  });

  it("hides an instance from another organization", async () => {
    const registry = new MemoryInstanceRegistry();
    const created = await provisionInstance(provisionInput(), {
      registry,
      runs: registry,
      provider: new MemoryComputeProvider(),
    });
    expect(
      await instanceForOrganization(registry, "org_b", created.instance.instanceId),
    ).toBeUndefined();
    expect(
      await instanceForOrganization(registry, "org_a", created.instance.instanceId),
    ).toMatchObject({ instanceId: created.instance.instanceId });
    expect(await activeInstanceIdForHostname(registry, "acme.example.test")).toBe(
      created.instance.instanceId,
    );
  });
});

describe("cloudflare containers provider", () => {
  it("starts and checks the recorded name on the deployed runtime", async () => {
    const runtime = new RecordedContainerRuntime();
    const provider = new CloudflareContainersProvider(runtime);
    await provider.start("inst_a", { size: "basic", image: "dash-web" });
    expect(await provider.health("inst_a")).toEqual({ ok: true });
    await provider.stop("inst_a");
    expect(await provider.health("inst_a")).toEqual({ ok: false });
    await provider.applySpec("inst_a", { size: "standard-1", image: "dash-web" });
    expect(await provider.health("inst_a")).toEqual({ ok: true });
  });
});
