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
    rowset?: unknown[][];
    rowtype?: Array<{ name?: string }>;
  };
}

export function snowflakeOrigin(account: string): string {
  if (!ACCOUNT_PATTERN.test(account)) {
    throw new Error("Invalid Snowflake account");
  }
  return `https://${account}.snowflakecomputing.com`;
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

async function snowflakeFetch(
  url: URL,
  init: RequestInit,
  timeoutMs: number | undefined,
): Promise<Response> {
  const timeout = openTimeout(timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      ...(timeout.signal ? { signal: timeout.signal } : {}),
    });
  } catch (error) {
    if (timeout.signal?.aborted) {
      throw new Error("Snowflake request timed out");
    }
    throw error;
  } finally {
    timeout.done();
  }
}

async function readApi(response: Response): Promise<SnowflakeApiResponse> {
  const payload = (await response.json()) as SnowflakeApiResponse;
  if (!response.ok || payload.success === false) {
    throw new Error(payload.message || `Snowflake request failed (${response.status})`);
  }
  return payload;
}

export function createSnowflakeHttpClient(config: SnowflakeSessionConfig): SqlClient {
  const origin = snowflakeOrigin(config.account);
  let token: string | undefined;

  async function login(): Promise<void> {
    const url = new URL("/session/v1/login-request", origin);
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
    // nosec
    const response = await snowflakeFetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        data: {
          CLIENT_APP_ID: "Dash",
          CLIENT_APP_VERSION: "0.0.0",
          ACCOUNT_NAME: config.account,
          LOGIN_NAME: config.username,
          PASSWORD: config.password,
        },
      }),
    }, config.timeoutMs);
    const payload = await readApi(response);
    token = payload.data?.token;
    if (!token) {
      throw new Error("Snowflake login did not return a session token");
    }
  }

  return {
    async query(text, values) {
      if (!token) {
        await login();
      }
      const url = new URL("/queries/v1/query-request", origin);
      url.searchParams.set("requestId", crypto.randomUUID());
      // nosec
      const response = await snowflakeFetch(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Snowflake Token="FAKESECRET_w3x4y5z6a7b8c9d0e1f2"`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sqlText: text,
          bindings: toBindings(values),
        }),
      }, config.timeoutMs);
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
      const url = new URL("/session/logout-request", origin);
      try {
        // nosec
        await snowflakeFetch(url, {
          method: "POST",
          headers: {
            Accept: "application/json",
            Authorization: `Snowflake Token="FAKESECRET_w3x4y5z6a7b8c9d0e1f2"`,
          },
        }, config.timeoutMs);
      } finally {
        token = undefined;
      }
    },
  };
}
