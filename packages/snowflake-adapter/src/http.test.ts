import { afterEach, describe, expect, it, vi } from "vitest";
import { SnowflakeAdapter } from "./adapter.ts";
import { createSnowflakeHttpClient } from "./http.ts";

const SESSION_TOKEN = "ver:1-hint:abc123=";
const LOGIN_AGAIN = "User must login again to access the service.";
const ORG_HOST = "orgname-accountname.snowflakecomputing.com";
const LOCATOR_HOST = "xy12345.us-east-1.aws.snowflakecomputing.com";

interface SeenRequest {
  url: URL;
  method: string;
  redirect: string | null;
  authorization: string | null;
  body: string | null;
}

const seen: SeenRequest[] = [];

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function loginAgain(): Response {
  return jsonResponse(401, {
    success: false,
    code: "390104",
    message: LOGIN_AGAIN,
  });
}

function sessionOk(): Response {
  return jsonResponse(200, {
    success: true,
    data: {
      token: SESSION_TOKEN,
      masterToken: "master-token",
    },
  });
}

function queryOk(): Response {
  return jsonResponse(200, {
    success: true,
    data: {
      rowtype: [{ name: "ok" }],
      rowset: [[1]],
    },
  });
}

function redirectTo(status: number, location: string): Response {
  return new Response(null, {
    status,
    headers: { Location: location },
  });
}

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") {
    return new URL(input);
  }
  if (input instanceof URL) {
    return new URL(input.href);
  }
  return new URL(input.url);
}

/**
 * The default fetch follows a redirect and drops Authorization.
 * Manual mode returns that redirect. The client sends the token on the next host.
 */
function installFetch(
  route: (request: SeenRequest) => Response,
): void {
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : null;
      const request: SeenRequest = {
        url: requestUrl(input),
        method: init?.method ?? "GET",
        redirect: init?.redirect ?? null,
        authorization: headers.get("authorization"),
        body,
      };
      seen.push(request);
      if ((init?.redirect ?? "follow") !== "manual" && request.url.hostname === ORG_HOST) {
        return loginAgain();
      }
      return route(request);
    },
  );
}

afterEach(() => {
  seen.length = 0;
  vi.unstubAllGlobals();
});

function orgAccountAdapter(): SnowflakeAdapter {
  return SnowflakeAdapter.fromConfig({
    kind: "snowflake",
    account: "ORGNAME-ACCOUNTNAME",
    user: "svc_dash",
    password: "example-password",
    warehouse: "COMPUTE_WH",
  });
}

describe("Snowflake session", () => {
  it("queries the host that issued the session token", async () => {
    installFetch((request) => {
      if (request.url.pathname === "/session/v1/login-request") {
        if (request.url.hostname === ORG_HOST) {
          return redirectTo(
            307,
            `https://${LOCATOR_HOST}/session/v1/login-request${request.url.search}`,
          );
        }
        return sessionOk();
      }
      if (request.url.pathname === "/queries/v1/query-request") {
        if (request.url.hostname !== LOCATOR_HOST) {
          return loginAgain();
        }
        if (request.authorization !== `Snowflake Token="${SESSION_TOKEN}"`) {
          return loginAgain();
        }
        return queryOk();
      }
      return jsonResponse(200, { success: true });
    });

    const adapter = orgAccountAdapter();
    const result = await adapter.testConnection();
    expect(result.ok).toBe(true);
    expect(result.message).toBe("Connected to Snowflake");
    await adapter.close();

    const login = seen.filter((request) => request.url.pathname === "/session/v1/login-request");
    expect(login.map((request) => request.url.hostname)).toEqual([ORG_HOST, LOCATOR_HOST]);
    expect(login[0]?.redirect).toBe("manual");
    expect(login[1]?.body).toContain('"ACCOUNT_NAME":"ORGNAME-ACCOUNTNAME"');
    expect(login[1]?.body).toContain('"PASSWORD":"example-password"');
    expect(login[0]?.url.searchParams.get("warehouse")).toBe("COMPUTE_WH");
    expect(login[0]?.url.searchParams.get("requestId")).toBeTruthy();

    const query = seen.filter((request) => request.url.pathname === "/queries/v1/query-request");
    expect(query.map((request) => request.url.hostname)).toEqual([LOCATOR_HOST]);
    expect(query[0]?.authorization).toBe(`Snowflake Token="${SESSION_TOKEN}"`);
    expect(query[0]?.body).not.toContain("example-password");

    const logout = seen.find((request) => request.url.pathname === "/session");
    expect(logout?.url.hostname).toBe(LOCATOR_HOST);
    expect(logout?.url.searchParams.get("delete")).toBe("true");
    expect(logout?.authorization).toBe(`Snowflake Token="${SESSION_TOKEN}"`);
    expect(logout?.method).toBe("POST");
  });

  it("sends the session token again when a query changes host", async () => {
    installFetch((request) => {
      if (request.url.pathname === "/session/v1/login-request") {
        return sessionOk();
      }
      if (request.url.pathname === "/queries/v1/query-request") {
        if (request.url.hostname === ORG_HOST) {
          return redirectTo(
            307,
            `https://${LOCATOR_HOST}/queries/v1/query-request${request.url.search}`,
          );
        }
        if (request.authorization !== `Snowflake Token="${SESSION_TOKEN}"`) {
          return loginAgain();
        }
        return queryOk();
      }
      return jsonResponse(200, { success: true });
    });

    const result = await orgAccountAdapter().testConnection();
    expect(result).toMatchObject({ ok: true, message: "Connected to Snowflake" });
    const query = seen.filter((request) => request.url.pathname === "/queries/v1/query-request");
    expect(query.map((request) => request.url.hostname)).toEqual([ORG_HOST, LOCATOR_HOST]);
    expect(query[1]?.authorization).toBe(`Snowflake Token="${SESSION_TOKEN}"`);
    expect(query[1]?.method).toBe("POST");
    expect(query[1]?.body).toContain('SELECT 1 AS \\"ok\\"');
  });

  it("does not send the password again after a 303 redirect", async () => {
    installFetch((request) => {
      if (request.url.pathname === "/session/v1/login-request") {
        if (request.url.hostname === ORG_HOST) {
          return redirectTo(303, `https://${LOCATOR_HOST}/session/v1/login-request`);
        }
        expect(request.method).toBe("GET");
        expect(request.body).toBeNull();
        return sessionOk();
      }
      if (request.authorization === `Snowflake Token="${SESSION_TOKEN}"`) {
        return queryOk();
      }
      return loginAgain();
    });
    const result = await orgAccountAdapter().testConnection();
    expect(result.ok).toBe(true);
    const login = seen.filter((request) => request.url.pathname === "/session/v1/login-request");
    expect(login[1]?.body ?? "").not.toContain("example-password");
  });

  it("rejects a redirect that leaves Snowflake", async () => {
    const targets = [
      "https://evil.example/session/v1/login-request",
      "http://xy12345.snowflakecomputing.com/session/v1/login-request",
      "https://user:secret@xy12345.snowflakecomputing.com/session/v1/login-request",
      "https://xy12345.snowflakecomputing.com.evil.example/session/v1/login-request",
    ];
    for (const target of targets) {
      seen.length = 0;
      installFetch((request) => {
        if (request.url.hostname === ORG_HOST) {
          return redirectTo(307, target);
        }
        return sessionOk();
      });
      const result = await orgAccountAdapter().testConnection();
      expect(result.ok).toBe(false);
      expect(result.message).toBe("Snowflake redirect target is not allowed");
      expect(seen.map((request) => request.url.hostname)).toEqual([ORG_HOST]);
    }
  });

  it("stops after too many Snowflake redirects", async () => {
    installFetch((request) => {
      const next = new URL(request.url);
      const hop = Number(next.searchParams.get("hop") ?? "0") + 1;
      next.searchParams.set("hop", String(hop));
      return redirectTo(307, next.toString());
    });
    const result = await orgAccountAdapter().testConnection();
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Snowflake redirect limit exceeded");
    expect(seen).toHaveLength(6);
  });

  it("rejects a redirect with no location", async () => {
    installFetch(() => new Response(null, { status: 307 }));
    const result = await orgAccountAdapter().testConnection();
    expect(result.message).toBe("Snowflake redirect did not include a location");
  });

  it("rejects a session token that cannot go in a header", async () => {
    installFetch(() =>
      jsonResponse(200, { success: true, data: { token: 'ver:1-hint:"quoted"' } }),
    );
    const result = await orgAccountAdapter().testConnection();
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Snowflake session token is not valid");
    expect(seen.map((request) => request.url.pathname)).toEqual(["/session/v1/login-request"]);
  });

  it.each([
    ["ORGNAME-ACCOUNTNAME", "ORGNAME-ACCOUNTNAME", ORG_HOST],
    ["xy12345.us-east-1.aws", "xy12345", LOCATOR_HOST],
    ["acme-prod-extra.global", "acme-prod", "acme-prod-extra.global.snowflakecomputing.com"],
  ])("sends account %s as %s", async (account, accountName, host) => {
    installFetch((request) => {
      if (request.url.pathname === "/session/v1/login-request") {
        return sessionOk();
      }
      if (request.authorization === `Snowflake Token="${SESSION_TOKEN}"`) {
        return queryOk();
      }
      return loginAgain();
    });
    const client = createSnowflakeHttpClient({
      account,
      username: "svc_dash",
      password: "example-password",
    });
    const result = await client.query('SELECT 1 AS "ok"');
    expect(result.rows).toEqual([{ ok: 1 }]);
    const login = seen[0];
    expect(login?.url.hostname).toBe(host);
    expect(JSON.parse(login?.body ?? "{}")).toMatchObject({
      data: { ACCOUNT_NAME: accountName, LOGIN_NAME: "svc_dash" },
    });
    await client.end();
  });
});

describe("createSnowflakeHttpClient timeout", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("omits the abort signal when timeoutMs is absent", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, _init?: RequestInit) =>
      jsonResponse(200, {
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
      const init = call[1] as RequestInit | undefined;
      expect(init?.signal).toBeUndefined();
      expect(init?.redirect).toBe("manual");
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
