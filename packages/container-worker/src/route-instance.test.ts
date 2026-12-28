import { describe, expect, it } from "vitest";
import { lookupRegistryHostname, routeContainerInstance } from "./route-instance.ts";

const on = {
  DASH_CLOUD_INSTANCES: "true",
  DASH_CLOUD_BASE_DOMAIN: "example.test",
  CLOUD_REGISTRY_ORIGIN: "https://dev.dash.io",
};

describe("container instance routing", () => {
  it("keeps the dev instance when the switch is off", async () => {
    let calls = 0;
    const decision = await routeContainerInstance("acme.example.test", {}, async () => {
      calls += 1;
      return new Response("no", { status: 500 });
    });
    expect(decision).toEqual({ ok: true, instanceId: "dev" });
    expect(calls).toBe(0);
  });

  it("routes a known host under the base domain to the registry instance id", async () => {
    const decision = await routeContainerInstance("Acme.Example.Test:443", on, async (input) => {
      const url = new URL(String(input));
      expect(url.pathname).toBe("/api/cloud/resolve");
      expect(url.searchParams.get("host")).toBe("acme.example.test");
      expect(url.searchParams.get("instanceId")).toBeNull();
      return Response.json({ instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    });
    expect(decision).toEqual({ ok: true, instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
  });

  it("does not route a custom domain or a reserved name", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return Response.json({ instanceId: "abc123" });
    };
    expect(await routeContainerInstance("acme.customer.test", on, fetchImpl)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await routeContainerInstance("www.example.test", on, fetchImpl)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(calls).toBe(0);
  });

  it("does not send an unknown host to the dev instance", async () => {
    const decision = await routeContainerInstance("missing.example.test", on, async () => {
      return new Response("missing", { status: 404 });
    });
    expect(decision).toMatchObject({ ok: false, status: 404, code: "unknown_host" });
  });

  it("fails closed when the switch is on and the registry origin is absent", async () => {
    const decision = await routeContainerInstance("acme.example.test", {
      DASH_CLOUD_INSTANCES: "true",
      DASH_CLOUD_BASE_DOMAIN: "example.test",
    });
    expect(decision).toMatchObject({ ok: false, status: 503, code: "registry_unavailable" });
  });

  it("reads only the instance id from the registry response", async () => {
    const instanceId = await lookupRegistryHostname(
      "https://dev.dash.io",
      "acme.example.test",
      async () =>
        Response.json({
          instanceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          organizationId: "org_b",
        }),
    );
    expect(instanceId).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("rejects a registry instance id that is not an immutable id", async () => {
    const instanceId = await lookupRegistryHostname(
      "https://dev.dash.io",
      "acme.example.test",
      async () => Response.json({ instanceId: "dev" }),
    );
    expect(instanceId).toBeUndefined();
  });
});
