import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  BigQueryHttpError,
  BigQueryUploadUnsupportedError,
  bigQueryEndpoint,
  createBigQueryClient,
  signServiceAccountJwt,
} from "./http.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function requestInit(fetchImpl: { mock: { calls: unknown[][] } }, index: number): RequestInit {
  const init = fetchImpl.mock.calls[index]?.[1];
  if (!init || typeof init !== "object") {
    throw new Error(`missing request init at call ${index}`);
  }
  return init as RequestInit;
}

describe("BigQuery HTTP client", () => {
  it("decodes emulator rows without sending credentials", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        jobComplete: true,
        schema: {
          fields: [
            { name: "id", type: "INTEGER", mode: "REQUIRED" },
            { name: "note", type: "STRING", mode: "NULLABLE" },
            { name: "active", type: "BOOLEAN" },
          ],
        },
        rows: [{ f: [{ v: "4" }, { v: null }, { v: "true" }] }],
      }),
    );
    const client = createBigQueryClient({
      projectId: "dash",
      dataset: "analytics",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    const result = await client.query("SELECT 1", [
      { name: "p0", type: "INT64", value: 4 },
    ]);
    expect(result.rows).toEqual([{ id: 4, note: null, active: true }]);
    expect(result.fields[0]).toEqual({ name: "id", type: "INT64", mode: "REQUIRED" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const init = requestInit(fetchImpl, 0);
    expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
      "http://127.0.0.1:9059/bigquery/v2/projects/dash/queries",
    );
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    const body = JSON.parse(String(init.body)) as {
      queryParameters: Array<{ parameterValue: { value: string } }>;
    };
    expect(body.queryParameters[0]?.parameterValue.value).toBe("4");
  });

  it("does not send a stored service account token to a non-Google endpoint", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        jobComplete: true,
        schema: { fields: [{ name: "ok", type: "INTEGER" }] },
        rows: [{ f: [{ v: "1" }] }],
      }),
    );
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      credentials: {
        client_email: "dash@example.iam.gserviceaccount.com",
        private_key: privateKey,
      },
      fetchImpl,
      env: {},
    });
    await client.query("SELECT 1 AS ok");
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(String(fetchImpl.mock.calls[0]?.[0])).not.toContain("googleapis.com");
    expect(new Headers(requestInit(fetchImpl, 0).headers).has("Authorization")).toBe(false);
    expect(String(requestInit(fetchImpl, 0).body)).not.toContain("PRIVATE KEY");
  });

  it("signs a service account token and sends it only to Google", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ access_token: "ya29.test", expires_in: 3600 });
      }
      return jsonResponse({
        jobComplete: true,
        schema: { fields: [{ name: "ok", type: "INTEGER" }] },
        rows: [{ f: [{ v: "1" }] }],
      });
    });
    const client = createBigQueryClient({
      projectId: "dash",
      credentials: {
        client_email: "dash@example.iam.gserviceaccount.com",
        private_key: privateKey,
      },
      fetchImpl,
      env: {},
    });
    const result = await client.query("SELECT 1 AS ok");
    expect(result.rows).toEqual([{ ok: 1 }]);
    const tokenInit = requestInit(fetchImpl, 0);
    const params = new URLSearchParams(String(tokenInit.body));
    const assertion = params.get("assertion") ?? "";
    const [header, payload, signature] = assertion.split(".");
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header}.${payload}`);
    verifier.end();
    expect(verifier.verify(publicKey, Buffer.from(signature ?? "", "base64url"))).toBe(true);
    const claims = JSON.parse(Buffer.from(payload ?? "", "base64url").toString()) as {
      iss: string;
      scope: string;
    };
    expect(claims.iss).toBe("dash@example.iam.gserviceaccount.com");
    expect(claims.scope).toBe("https://www.googleapis.com/auth/bigquery");
    const queryInit = requestInit(fetchImpl, 1);
    expect(new Headers(queryInit.headers).get("Authorization")).toBe("Bearer ya29.test");
    expect(String(queryInit.body)).not.toContain("PRIVATE KEY");
    expect(String(tokenInit.body)).not.toContain("PRIVATE KEY");
  });

  it("keeps exact numeric text, converts timestamps, and shortens the server wait", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        jobComplete: true,
        schema: {
          fields: [
            { name: "precise", type: "NUMERIC" },
            { name: "when", type: "TIMESTAMP" },
            { name: "whole", type: "NUMERIC" },
          ],
        },
        rows: [
          {
            f: [
              { v: "12345678901234567.123456789" },
              { v: "1.7040672E9" },
              { v: "10" },
            ],
          },
        ],
      }),
    );
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    const result = await client.query("SELECT precise");
    expect(result.rows[0]).toEqual({
      precise: "12345678901234567.123456789",
      when: new Date(1.7040672e9 * 1000).toISOString(),
      whole: 10,
    });
    const body = JSON.parse(String(requestInit(fetchImpl, 0).body)) as { timeoutMs: number };
    expect(body.timeoutMs).toBe(10_000);
  });

  it("rejects a private or link-local API endpoint", () => {
    for (const endpoint of [
      "http://169.254.169.254",
      "http://10.0.0.5:9000",
      "http://192.168.0.1",
      "http://172.16.0.1",
      "http://0.0.0.0",
      "http://metadata.google.internal",
      "http://metadata.google.internal.",
      "http://[::ffff:169.254.169.254]",
      "http://[::]",
      "http://[fe80::1]",
      "http://[fc00::1]",
      "http://[fd00:ec2::254]",
    ]) {
      expect(() => bigQueryEndpoint(endpoint)).toThrow(/private or link-local/);
    }
    expect(bigQueryEndpoint("http://127.0.0.1:9059").origin).toBe("http://127.0.0.1:9059");
    expect(bigQueryEndpoint("http://[::1]:9059").hostname).toBe("[::1]");
    expect(bigQueryEndpoint("http://[::ffff:127.0.0.1]:9059").hostname).toBe("[::ffff:7f00:1]");
  });

  it("rejects plaintext Google endpoints and explains a missing credential", async () => {
    expect(() =>
      createBigQueryClient({
        projectId: "dash",
        apiEndpoint: "http://bigquery.googleapis.com",
        env: {},
      }),
    ).toThrow(/https/);
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const client = createBigQueryClient({
      projectId: "dash",
      fetchImpl,
      env: {},
    });
    await expect(client.query("SELECT 1")).rejects.toThrow(/credentials are required/);
  });

  it("polls until a query job finishes", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes("/queries/job-9")) {
        return jsonResponse({
          jobComplete: true,
          schema: { fields: [{ name: "id", type: "INTEGER" }] },
          rows: [{ f: [{ v: "7" }] }],
        });
      }
      return jsonResponse({
        jobComplete: false,
        jobReference: { jobId: "job-9", projectId: "dash" },
      });
    });
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    const result = await client.query("SELECT id");
    expect(result.rows).toEqual([{ id: 7 }]);
    expect(result.fields[0]?.type).toBe("INT64");
  });

  it("follows a query page token", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const href = String(url);
      if (href.includes("pageToken=next")) {
        return jsonResponse({
          jobComplete: true,
          rows: [{ f: [{ v: "2" }] }],
        });
      }
      return jsonResponse({
        jobComplete: true,
        jobReference: { jobId: "job-1", projectId: "dash" },
        pageToken: "next",
        schema: { fields: [{ name: "id", type: "INTEGER" }] },
        rows: [{ f: [{ v: "1" }] }],
      });
    });
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    const result = await client.query("SELECT id FROM t");
    expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("sends a dropped table delete one more time", async () => {
    const cases: unknown[] = [];
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    cases.push(timeout);
    const closed = new TypeError("fetch failed");
    closed.cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
    cases.push(closed);
    for (const dropped of cases) {
      let calls = 0;
      const fetchImpl = vi.fn<typeof fetch>(async () => {
        calls += 1;
        if (calls === 1) throw dropped;
        return new Response(null, { status: 204 });
      });
      const client = createBigQueryClient({
        projectId: "dash",
        apiEndpoint: "http://127.0.0.1:9059",
        fetchImpl,
        env: {},
      });
      await client.deleteTable("analytics", "orders");
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(requestInit(fetchImpl, 0).method).toBe("DELETE");
    }
  });

  it("fails a table delete after a second drop", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      const timeout = new Error("The operation was aborted due to timeout");
      timeout.name = "TimeoutError";
      throw timeout;
    });
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    await expect(client.deleteTable("analytics", "orders")).rejects.toThrow(/timed out after 15000 ms/);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("surfaces API errors and refuses a closed client", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: { message: "Unrecognized name: nope" } }, 400),
    );
    const client = createBigQueryClient({
      projectId: "dash",
      apiEndpoint: "http://127.0.0.1:9059",
      fetchImpl,
      env: {},
    });
    await expect(client.query("SELECT nope")).rejects.toThrow("Unrecognized name: nope");
    await client.end();
    await expect(client.query("SELECT 1")).rejects.toThrow(/closed/);
  });

  it("reads a service account file and lists datasets", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url) === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ access_token: "ya29.file", expires_in: 3600 });
      }
      return jsonResponse({
        datasets: [{ datasetReference: { datasetId: "analytics", projectId: "dash" } }],
      });
    });
    const client = createBigQueryClient({
      projectId: "dash",
      fetchImpl,
      env: { GOOGLE_APPLICATION_CREDENTIALS: "/tmp/dash-sa.json" },
      readFile: () =>
        JSON.stringify({
          type: "service_account",
          client_email: "file@example.iam.gserviceaccount.com",
          private_key: privateKey,
        }),
    });
    await expect(client.listDatasets()).resolves.toEqual(["analytics"]);
    const jwt = signServiceAccountJwt("file@example.iam.gserviceaccount.com", privateKey.replaceAll("\n", "\\n"));
    expect(jwt.split(".")).toHaveLength(3);
  });

  it("loads rows into Google BigQuery with a multipart job and waits until it is done", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const text = String(url);
      if (text === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ access_token: "ya29.load", expires_in: 3600 });
      }
      if (text.includes("/upload/")) {
        return jsonResponse({ jobReference: { jobId: "job", location: "EU" }, status: { state: "RUNNING" } });
      }
      return jsonResponse({ status: { state: "DONE" } });
    });
    const client = createBigQueryClient({
      projectId: "dash",
      location: "EU",
      credentials: { client_email: "dash@example.iam.gserviceaccount.com", private_key: privateKey },
      fetchImpl,
      env: {},
    });
    await client.loadRows("fernway_marketing", "campaigns", {
      schema: [{ name: "id", type: "STRING", mode: "REQUIRED" }],
      description: "Campaigns",
      rows: [{ id: "a" }, { id: "b" }],
    });
    const upload = new URL(String(fetchImpl.mock.calls[1]?.[0]));
    expect(upload.pathname).toBe("/upload/bigquery/v2/projects/dash/jobs");
    expect(upload.searchParams.get("uploadType")).toBe("multipart");
    const init = requestInit(fetchImpl, 1);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer ya29.load");
    expect(new Headers(init.headers).get("Content-Type")).toMatch(/^multipart\/related; boundary=/);
    const body = String(init.body);
    expect(body).toContain('"writeDisposition":"WRITE_TRUNCATE"');
    expect(body).toContain('"destinationTable":{"projectId":"dash","datasetId":"fernway_marketing","tableId":"campaigns"}');
    expect(body).toContain('{"id":"a"}\n{"id":"b"}');
    const poll = new URL(String(fetchImpl.mock.calls[2]?.[0]));
    expect(poll.pathname).toMatch(/^\/bigquery\/v2\/projects\/dash\/jobs\/dash_seed_campaigns_/);
    expect(poll.searchParams.get("location")).toBe("EU");
  });

  it("reports a failed load job", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ status: { state: "DONE", errorResult: { message: "Provided Schema does not match" } } }),
    );
    const client = createBigQueryClient({ projectId: "dash", apiEndpoint: "http://127.0.0.1:9059", fetchImpl, env: {} });
    await expect(
      client.loadRows("fernway_marketing", "campaigns", { schema: [], rows: [] }),
    ).rejects.toThrow("BigQuery load job failed: Provided Schema does not match");
  });

  it("asks for streaming inserts when an emulator refuses the upload, and never for Google", async () => {
    const refuse = vi.fn<typeof fetch>(async () => new Response("not found", { status: 404 }));
    const emulator = createBigQueryClient({ projectId: "dash", apiEndpoint: "http://127.0.0.1:9059", fetchImpl: refuse, env: {} });
    await expect(emulator.loadRows("d", "t", { schema: [], rows: [] })).rejects.toBeInstanceOf(BigQueryUploadUnsupportedError);

    const google = vi.fn<typeof fetch>(async (url) =>
      String(url).includes("oauth2") ? jsonResponse({ access_token: "ya29.x", expires_in: 3600 }) : new Response("not found", { status: 404 }),
    );
    const client = createBigQueryClient({
      projectId: "dash",
      credentials: { client_email: "dash@example.iam.gserviceaccount.com", private_key: privateKey },
      fetchImpl: google,
      env: {},
    });
    const failure = await client.loadRows("d", "t", { schema: [], rows: [] }).catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(BigQueryUploadUnsupportedError);
    expect(String(failure)).toContain("BigQuery request failed (404)");
  });

  it("reads a missing dataset or table as null and treats a missing delete target as done", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 404 });
      if (String(url).endsWith("/datasets/present")) return jsonResponse({ description: "Owned" });
      return jsonResponse({ error: { code: 404, message: "Not found" } }, 404);
    });
    const client = createBigQueryClient({ projectId: "dash", apiEndpoint: "http://127.0.0.1:9059", fetchImpl, env: {} });
    await expect(client.getDataset("present")).resolves.toEqual({ description: "Owned" });
    await expect(client.getDataset("missing")).resolves.toBeNull();
    await expect(client.getTable("missing", "t")).resolves.toBeNull();
    await expect(client.deleteDataset("missing")).resolves.toBeUndefined();
    const deleteUrl = new URL(String(fetchImpl.mock.calls[3]?.[0]));
    expect(deleteUrl.searchParams.get("deleteContents")).toBe("true");
  });

  it("raises a missing project and reads a missing dataset as null", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      const path = String(url);
      if (path.endsWith("/datasets/missing")) {
        return jsonResponse({ error: { code: 404, message: "Not found: Dataset dash:missing" } }, 404);
      }
      return jsonResponse({ error: { code: 404, message: "Not found: Project dash" } }, 404);
    });
    const client = createBigQueryClient({ projectId: "dash", apiEndpoint: "http://127.0.0.1:9059", fetchImpl, env: {} });
    await expect(client.getDataset("missing")).resolves.toBeNull();
    await expect(client.getDataset("other")).rejects.toBeInstanceOf(BigQueryHttpError);
    await expect(client.getDataset("other")).rejects.toMatchObject({ status: 404 });
  });

  it("raises the first row error from a streaming insert", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ insertErrors: [{ index: 0, errors: [{ message: "no such field: extra" }] }] }),
    );
    const client = createBigQueryClient({ projectId: "dash", apiEndpoint: "http://127.0.0.1:9059", fetchImpl, env: {} });
    await expect(client.insertRows("d", "t", [{ extra: 1 }], "t_0")).rejects.toThrow("BigQuery insert failed: no such field: extra");
    const body = JSON.parse(String(requestInit(fetchImpl, 0).body)) as { rows: Array<{ insertId: string }> };
    expect(body.rows[0]?.insertId).toBe("t_0_0");
  });
});
