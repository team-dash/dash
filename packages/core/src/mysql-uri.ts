/**
 * These functions parse a MySQL connection URI.
 * They use the URL parser. They do not use Node.js modules.
 * The data source form and the MySQL adapter call them.
 */

export type MysqlUriVerify = "required" | "verify-ca" | "verify-identity";

export interface ParsedMysqlUri {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  /** Present when the URI names a certificate check. Absent means the default check. */
  verify?: MysqlUriVerify;
}

const MAX_URI_LENGTH = 2048;

/**
 * The URL parser is on globalThis in the browser and in Node.js.
 * This local type lets another package import the file without the DOM library.
 */
interface MysqlUrl {
  protocol: string;
  pathname: string;
  port: string;
  hostname: string;
  username: string;
  password: string;
  searchParams: {
    get(name: string): string | null;
  };
}

function readMysqlUrl(connectionString: string): MysqlUrl {
  const Url = (globalThis as unknown as { URL: new (input: string) => MysqlUrl }).URL;
  return new Url(connectionString);
}

function sslFromSearch(params: MysqlUrl["searchParams"]): { ssl?: boolean; verify?: MysqlUriVerify } {
  const raw = params.get("ssl") ?? params.get("ssl-mode") ?? params.get("sslMode");
  if (raw == null || raw === "") {
    return {};
  }
  const normalized = raw.trim().toUpperCase();
  if (
    normalized === "FALSE" ||
    normalized === "0" ||
    normalized === "DISABLED" ||
    normalized === "DISABLE"
  ) {
    return { ssl: false };
  }
  if (normalized === "TRUE" || normalized === "1") {
    return { ssl: true };
  }
  if (normalized === "REQUIRED" || normalized === "PREFERRED") {
    return { ssl: true, verify: "required" };
  }
  if (normalized === "VERIFY_CA") {
    return { ssl: true, verify: "verify-ca" };
  }
  if (normalized === "VERIFY_IDENTITY") {
    return { ssl: true, verify: "verify-identity" };
  }
  throw new Error("Invalid MySQL SSL option");
}

export function parseMysqlConnectionString(connectionString: string): ParsedMysqlUri {
  if (!connectionString || connectionString.length > MAX_URI_LENGTH) {
    throw new Error("MySQL connection string is invalid");
  }
  let url: MysqlUrl;
  try {
    url = readMysqlUrl(connectionString);
  } catch {
    throw new Error("Invalid MySQL connection string");
  }
  if (url.protocol !== "mysql:") {
    throw new Error("MySQL connection string must use the mysql:// scheme");
  }
  const pathname = url.pathname.replace(/^\//, "");
  if (pathname.includes("/")) {
    throw new Error("MySQL connection string can include one database");
  }
  let database: string | undefined;
  if (pathname) {
    try {
      database = decodeURIComponent(pathname);
    } catch {
      throw new Error("MySQL database name is invalid");
    }
  }
  const port = url.port ? Number(url.port) : undefined;
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error("MySQL port is invalid");
  }
  const ssl = sslFromSearch(url.searchParams);
  return {
    host: url.hostname || undefined,
    port,
    database: database || undefined,
    user: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    ssl: ssl.ssl,
    ...(ssl.verify ? { verify: ssl.verify } : {}),
  };
}

/**
 * Read SSL from a connection URI.
 * Return undefined when the URI has no SSL key or the URI is not valid.
 */
export function mysqlSslFromUri(
  connectionString: string,
): { ssl: boolean; acceptSelfSigned: boolean } | undefined {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = parseMysqlConnectionString(trimmed);
    if (parsed.ssl === undefined) {
      return undefined;
    }
    return {
      ssl: parsed.ssl,
      acceptSelfSigned: parsed.verify === "required",
    };
  } catch {
    return undefined;
  }
}
