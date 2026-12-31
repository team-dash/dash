import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptsHost } from "./request.ts";
import { routeClass } from "./routes.ts";
import { serverRoutes } from "./test-tenancy.ts";

describe("route classes", () => {
  it("gives each method of each server route a class", () => {
    const routes = serverRoutes();
    expect(routes.length).toBeGreaterThan(50);
    const missing = routes.flatMap((route) =>
      Object.keys(route.handlers)
        .filter((method) => !routeClass(route.path.replace(/\$\w+/g, "x"), method))
        .map((method) => `${method} ${route.path}`),
    );
    expect(missing).toEqual([]);
  });

  it.each(["/api/dashboards/x/", "/api/datasets-x", "/api/other"])("does not guess the class of %s", (path) => {
    expect(routeClass(path, "GET")).toBe(path.endsWith("/") ? "organization" : undefined);
  });
});

describe("accepted addresses", () => {
  afterEach(() => vi.unstubAllEnvs());

  const request = (host: string, headers: Record<string, string> = {}) =>
    new Request("http://ignored.example/", { headers: { host, ...headers } });

  it("accepts only the public address in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DASH_PUBLIC_URL", "https://cloud.dash.io");
    expect(acceptsHost(request("cloud.dash.io"))).toBe(true);
    for (const host of ["evil.example", "cloud.dash.io.evil.example", "localhost:3000", "127.0.0.1"]) {
      expect(acceptsHost(request(host)), host).toBe(false);
    }
  });

  it("reads the forwarded host only behind a trusted proxy", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DASH_PUBLIC_URL", "https://cloud.dash.io");
    const forwarded = request("evil.example", { "x-forwarded-host": "cloud.dash.io" });
    expect(acceptsHost(forwarded)).toBe(false);
    vi.stubEnv("DASH_TRUST_PROXY", "true");
    expect(acceptsHost(forwarded)).toBe(true);
  });

  it("accepts a local address in development, and no public name", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DASH_PUBLIC_URL", "");
    expect(["localhost:3000", "192.168.1.20:3000", "[::1]:3000"].map((host) => acceptsHost(request(host)))).toEqual([
      true,
      true,
      true,
    ]);
    expect(acceptsHost(request("rebind.evil.example"))).toBe(false);
  });
});
