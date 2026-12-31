import { afterEach, describe, expect, it, vi } from "vitest";
import { error, json, parseCookies, sessionCookie, sessionTokenOf } from "./http.ts";

describe("cookies", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("parses and serializes the session cookie", () => {
    const header = sessionCookie("abc+def", false);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("Secure");
    const parsed = parseCookies(header.split(";")[0] ?? "");
    expect(parsed.dash_session).toBe("abc+def");
  });

  it("ignores a cookie that a sibling site can set, in production with many organizations", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DASH_MULTI_TENANCY", "true");
    vi.stubEnv("DEMO_ENVIRONMENT", "true");
    const header = sessionCookie("own", true);
    // A browser accepts the prefix only with these attributes, and with no Domain.
    expect(header).toMatch(/^__Host-dash_session=own; Path=\/;.* Secure/);
    expect(header).not.toContain("Domain");
    const token = (cookie: string) => sessionTokenOf(new Request("https://cloud.dash.io", { headers: { cookie } }));
    expect(token("dash_session=sibling; other=%E0%A4%A")).toBeUndefined();
    expect(token(`dash_session=sibling; other=%E0%A4%A; ${header.split(";")[0]}`)).toBe("own");
  });
});

describe("json responses", () => {
  it("tells a cache not to store the body", async () => {
    const created = json({ ok: true }, { status: 201, headers: { "cache-control": "public" } });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(created.headers.get("vary")).toBe("Cookie");
    expect(await created.json()).toEqual({ ok: true });

    const denied = error(401, "Sign in required.", "unauthorized");
    expect(denied.status).toBe(401);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(denied.headers.get("vary")).toBe("Cookie");
    expect(denied.headers.get("pragma")).toBeNull();
  });
});
