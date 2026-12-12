import { describe, expect, it } from "vitest";
import { error, json, parseCookies, sessionCookie } from "./http.ts";

describe("cookies", () => {
  it("parses and serializes the session cookie", () => {
    const header = sessionCookie("abc+def", false);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Lax");
    expect(header).not.toContain("Secure");
    const parsed = parseCookies(header.split(";")[0] ?? "");
    expect(parsed.dash_session).toBe("abc+def");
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
