export interface SqlQueryResult {
  rows: Record<string, unknown>[];
  fields?: Array<{ name: string }>;
}

export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<SqlQueryResult>;
  end(): Promise<void>;
}

const ACCOUNT_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const MAX_REDIRECTS = 5;

export interface SnowflakeSessionConfig {
  account: string;
  username: string;
  password?: string;
  warehouse?: string;
  database?: string;
  schema?: string;
  role?: string;
  /** Abort each HTTP call after this many milliseconds. */
  timeoutMs?: number;
}

interface SnowflakeApiResponse {
  success?: boolean;
  message?: string;
  data?: {
    token?: string;
    masterToken?: string;
    rowset?: unknown[][];
    rowtype?: Array<{ name?: string }>;
  };
}

interface SnowflakeResult {
  response: Response;
  url: URL;
}

export function snowflakeOrigin(account: string): string {
  if (!ACCOUNT_PATTERN.test(account)) {
    throw new Error("Invalid Snowflake account");
  }
  return `https://${account}.snowflakecomputing.com`;
}

function loginAccountName(account: string): string {
  const dot = account.indexOf(".");
  if (dot <= 0) {
    return account;
  }
  const label = account.slice(0, dot);
  const regionHead = account.slice(dot + 1).split(".")[0] ?? "";
  if (regionHead.toLowerCase() === "global") {
    const dash = label.lastIndexOf("-");
    if (dash > 0) {
      return label.slice(0, dash);
    }
  }
  return label;
}

function bindType(value: unknown): "TEXT" | "FIXED" | "BOOLEAN" {
  if (typeof value === "number") {
    return "FIXED";
  }
  if (typeof value === "boolean") {
    return "BOOLEAN";
  }
  return "TEXT";
}

function toBindings(
  values: unknown[] | undefined,
): Record<string, { type: string; value: string }> | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  const bindings: Record<string, { type: string; value: string }> = {};
  values.forEach((value, index) => {
    bindings[String(index + 1)] = {
      type: bindType(value),
      value: value === null || value === undefined ? "" : String(value),
    };
  });
  return bindings;
}

function isAllowedSnowflakeHost(url: URL): boolean {
  if (url.protocol !== "https:") {
    return false;
  }
  if (url.username !== "" || url.password !== "") {
    return false;
  }
  if (url.port !== "" && url.port !== "443") {
    return false;
  }
  const host = url.hostname;
  return (
    host.endsWith(".snowflakecomputing.com") ||
    host.endsWith(".snowflakecomputing.cn") ||
    host.endsWith(".snowflakecomputing.mil")
  );
}

function openTimeout(timeoutMs: number | undefined): { signal?: AbortSignal; done: () => void } {
  if (!timeoutMs || timeoutMs < 1) {
    return { done: () => undefined };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    done: () => clearTimeout(timer),
  };
}

function sessionAuthorization(token: string): string {
  // A quote or a control character in the token breaks the header value.
  if (!/^[\x21\x23-\x7E]+$/.test(token)) {
    throw new Error("Snowflake session token is not valid");
  }
  return `Snowflake Token="${token}"`;
}

async function readApi(response: Response): Promise<SnowflakeApiResponse> {
  const payload = (await response.json()) as SnowflakeApiResponse;
  if (!response.ok || payload.success === false) {
    throw new Error(payload.message || `Snowflake request failed (${response.status})`);
  }
  return payload;
}

/**
 * The HTTP client removes Authorization when a redirect changes the host.
 * Repeat the request on the next Snowflake host. Send the header again.
 */
async function snowflakeFetch(
  url: URL,
  init: { method: string; headers: Record<string, string>; body?: string },
  timeoutMs?: number,
): Promise<SnowflakeResult> {
  const timeout = openTimeout(timeoutMs);
  let current = url;
  let method = init.method;
  let body = init.body;
  let followed = 0;
  try {
    while (true) {
      // nosec
      const response = await fetch(current, {
        method,
        headers: init.headers,
        body,
        redirect: "manual",
        ...(timeout.signal ? { signal: timeout.signal } : {}),
      });
      if (!REDIRECT_STATUSES.has(response.status)) {
        return { response, url: current };
      }
      if (response.body) {
        await response.body.cancel();
      }
      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Snowflake redirect did not include a location");
      }
      if (followed >= MAX_REDIRECTS) {
        throw new Error("Snowflake redirect limit exceeded");
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw new Error("Snowflake redirect target is not allowed");
      }
      if (!isAllowedSnowflakeHost(next)) {
        throw new Error("Snowflake redirect target is not allowed");
      }
      followed += 1;
      // Status 303 drops the body. Every other redirect keeps the method and the body.
      if (response.status === 303) {
        method = "GET";
        body = undefined;
      }
      current = next;
    }
  } catch (error) {
    if (timeout.signal?.aborted) {
      throw new Error("Snowflake request timed out");
    }
    throw error;
  } finally {
    timeout.done();
  }
}

export function createSnowflakeHttpClient(config: SnowflakeSessionConfig): SqlClient {
  let origin = snowflakeOrigin(config.account);
  const accountName = loginAccountName(config.account);
  let token: string | undefined;

  async function send(
    url: URL,
    method: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<Response> {
    const result = await snowflakeFetch(url, { method, headers, body }, config.timeoutMs);
    origin = result.url.origin;
    return result.response;
  }

  async function login(): Promise<string> {
    const url = new URL("/session/v1/login-request", origin);
    url.searchParams.set("requestId", crypto.randomUUID());
    if (config.warehouse) {
      url.searchParams.set("warehouse", config.warehouse);
    }
    if (config.database) {
      url.searchParams.set("databaseName", config.database);
    }
    if (config.schema) {
      url.searchParams.set("schemaName", config.schema);
    }
    if (config.role) {
      url.searchParams.set("roleName", config.role);
    }
    const response = await send(
      url,
      "POST",
      {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      JSON.stringify({
        data: {
          CLIENT_APP_ID: "Dash",
          CLIENT_APP_VERSION: "0.0.0",
          ACCOUNT_NAME: accountName,
          LOGIN_NAME: config.username,
          PASSWORD: config.password,
        },
      }),
    );
    const payload = await readApi(response);
    const sessionToken = payload.data?.token;
    if (!sessionToken) {
      throw new Error("Snowflake login did not return a session token");
    }
    sessionAuthorization(sessionToken);
    token = sessionToken;
    return sessionToken;
  }

  return {
    async query(text, values) {
      const sessionToken = token ?? (await login());
      const url = new URL("/queries/v1/query-request", origin);
      url.searchParams.set("requestId", crypto.randomUUID());
      const response = await send(
        url,
        "POST",
        {
          Accept: "application/json",
          Authorization: sessionAuthorization(sessionToken),
          "Content-Type": "application/json",
        },
        JSON.stringify({
          sqlText: text,
          bindings: toBindings(values),
        }),
      );
      const payload = await readApi(response);
      const fields = (payload.data?.rowtype ?? []).map((column) => ({
        name: column.name ?? "",
      }));
      const rows = (payload.data?.rowset ?? []).map((row) => {
        const record: Record<string, unknown> = {};
        fields.forEach((field, index) => {
          record[field.name] = row[index];
        });
        return record;
      });
      return { rows, fields } satisfies SqlQueryResult;
    },
    async end() {
      if (!token) {
        return;
      }
      const url = new URL("/session", origin);
      url.searchParams.set("delete", "true");
      url.searchParams.set("requestId", crypto.randomUUID());
      const authorization = sessionAuthorization(token);
      try {
        await send(url, "POST", {
          Accept: "application/json",
          Authorization: authorization,
        });
      } finally {
        token = undefined;
      }
    },
  };
}
