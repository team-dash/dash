import { afterEach, describe, expect, it, vi } from "vitest";
import { createSnowflakeHttpClient } from "./http.ts";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createSnowflakeHttpClient timeout", () => {
  it("omits the abort signal when timeoutMs is absent", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      jsonResponse({
        success: true,
        data: { token: "session-token", rowset: [[1]], rowtype: [{ name: "N" }] },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const client = createSnowflakeHttpClient({ account: "xy12345", username: "analyst", password: "secret" });
    await client.query("SELECT 1");
    await client.end();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
    for (const call of fetchMock.mock.calls) {
      expect(call[1]?.signal).toBeUndefined();
    }
  });

  it("stops a login that exceeds timeoutMs", async () => {
    vi.stubGlobal("fetch", (_url: URL, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          reject(new Error("The operation was aborted"));
        });
      });
    });
    const client = createSnowflakeHttpClient({
      account: "xy12345",
      username: "analyst",
      password: "secret",
      timeoutMs: 30,
    });
    await expect(client.query("SELECT 1")).rejects.toThrow("Snowflake request timed out");
  });

  it("keeps a network error when the call is not timed out", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("network down");
    });
    const client = createSnowflakeHttpClient({
      account: "xy12345",
      username: "analyst",
      password: "secret",
      timeoutMs: 5_000,
    });
    await expect(client.query("SELECT 1")).rejects.toThrow("network down");
  });
});
