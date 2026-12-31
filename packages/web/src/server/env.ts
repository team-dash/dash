import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mongoUriDisablesTlsVerification } from "@dash/core";
import { ConnectionString } from "mongodb-connection-string-url";

const PLACEHOLDER_SECRET = "change-me-in-production";

/** Parse a `.env` file. Blank lines and `#` comments are ignored. Existing process env wins later. */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    let trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    if (trimmed.startsWith("export ")) {
      trimmed = trimmed.slice("export ".length).trim();
    }
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function findEnvFile(): string | undefined {
  const starts = [process.cwd()];
  try {
    starts.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // import.meta is always available in this ESM package.
  }
  for (const start of starts) {
    let dir = start;
    for (let depth = 0; depth < 6; depth += 1) {
      const candidate = resolve(dir, ".env");
      if (existsSync(candidate)) {
        return candidate;
      }
      const parent = resolve(dir, "..");
      if (parent === dir) {
        break;
      }
      dir = parent;
    }
  }
  return undefined;
}

/**
 * Development reads the repo `.env`. Vite does not copy unprefixed variables
 * into `process.env`, so `pnpm dev` would otherwise never see `MONGODB_URI`.
 * A variable already set in the environment wins. Production uses the process
 * environment only.
 */
function loadDotEnv(): void {
  if (process.env.NODE_ENV === "production") {
    return;
  }
  const file = findEnvFile();
  if (!file) {
    return;
  }
  let parsed: Record<string, string>;
  try {
    parsed = parseEnvFile(readFileSync(file, "utf8"));
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadDotEnv();

/** `DASH_SECRET`, or undefined when it has no value or the value from the example file. */
export function configuredSecret(): string | undefined {
  const value = process.env.DASH_SECRET?.trim();
  return value && value !== PLACEHOLDER_SECRET ? value : undefined;
}

function requiredSecret(): string {
  const configured = configuredSecret();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new Error("DASH_SECRET must be set to a strong value in production");
  }
  return process.env.DASH_SECRET?.trim() || "dash-dev-secret";
}

/** Database name from a MongoDB connection string, or an error when it is missing. */
export function databaseNameFromUri(uri: string, variable = "MONGODB_URI"): string {
  const value = uri.trim();
  if (!/^mongodb(?:\+srv)?:\/\/\S+$/i.test(value)) {
    throw new Error(`${variable} must use the mongodb:// or mongodb+srv:// scheme`);
  }
  let parsed: ConnectionString;
  try {
    parsed = new ConnectionString(value);
  } catch {
    throw new Error(`${variable} is not a valid MongoDB connection string`);
  }
  if (mongoUriDisablesTlsVerification(value)) {
    throw new Error(`${variable} cannot disable TLS verification`);
  }
  assertProductionTransport(parsed, variable);
  const pathname = parsed.pathname.replace(/^\//, "");
  if (!pathname || pathname.includes("/")) {
    throw new Error(`${variable} must include a database name`);
  }
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new Error(`${variable} database name is invalid`);
  }
}

function hostName(host: string): string {
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end === -1 ? host : host.slice(1, end);
  }
  const name = host.split(":")[0];
  return name ?? host;
}

function isLoopbackHost(host: string): boolean {
  const name = hostName(host).toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "::1";
}

function tlsRequested(parsed: ConnectionString): boolean {
  for (const [key, raw] of parsed.searchParams.entries()) {
    if (/^(?:tls|ssl)$/i.test(key) && raw === "true") {
      return true;
    }
  }
  return false;
}

/** Production refuses a remote MongoDB connection that does not use TLS. */
function assertProductionTransport(parsed: ConnectionString, variable: string): void {
  if (process.env.NODE_ENV !== "production") {
    return;
  }
  if (parsed.isSRV || tlsRequested(parsed) || parsed.hosts.every(isLoopbackHost)) {
    return;
  }
  throw new Error(`${variable} must enable TLS in production`);
}

/**
 * Atlas stores SCRAM users in `admin`. A URI that names `/dash` and omits
 * `authSource` would otherwise authenticate against `dash`, fail, and never
 * create that database. An explicit `authSource` is left to the driver.
 */
export function implicitAuthSource(uri: string): string | undefined {
  const value = uri.trim();
  if (!/^mongodb(?:\+srv)?:\/\/\S+$/i.test(value)) {
    return undefined;
  }
  let parsed: ConnectionString;
  try {
    parsed = new ConnectionString(value);
  } catch {
    return undefined;
  }
  if (!parsed.username) {
    return undefined;
  }
  for (const key of parsed.searchParams.keys()) {
    if (key === "authSource") {
      return undefined;
    }
  }
  return "admin";
}

export interface DatabaseTarget {
  uri: string;
  name: string;
  authSource?: string;
}

function databaseTarget(uri: string, variable: string): DatabaseTarget {
  return { uri, name: databaseNameFromUri(uri, variable), authSource: implicitAuthSource(uri) };
}

function sameDatabase(left: DatabaseTarget, right: DatabaseTarget): boolean {
  const hosts = (target: DatabaseTarget) =>
    new ConnectionString(target.uri).hosts.map((host) => host.toLowerCase()).sort().join(",");
  return left.name === right.name && hosts(left) === hosts(right);
}

/**
 * The MongoDB databases of this install. `data` is set only when
 * `DASH_DATA_MONGODB_URI` names a different database than `MONGODB_URI`.
 */
function databaseTargets(): { settings: DatabaseTarget; data?: DatabaseTarget } {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    throw new Error("MONGODB_URI must be set");
  }
  const settings = databaseTarget(uri, "MONGODB_URI");
  const dataUri = process.env.DASH_DATA_MONGODB_URI?.trim();
  if (!dataUri) return { settings };
  const data = databaseTarget(dataUri, "DASH_DATA_MONGODB_URI");
  return sameDatabase(settings, data) ? { settings } : { settings, data };
}

function demoEnvironmentOn(): boolean {
  // One switch for the demo host and for a local demo. It enables sample data.
  return (process.env.DEMO_ENVIRONMENT ?? "").trim().toLowerCase() === "true";
}

/**
 * Multi-tenancy is on unless `DASH_MULTI_TENANCY` is `false`. An unknown value
 * is an error, so that a typing mistake does not select a mode.
 *
 * A production server does not use that default yet. It needs an explicit
 * `true`, and only the demo environment can use `true`. See ADR 0048.
 */
export function multiTenancyEnabled(): boolean {
  const value = (process.env.DASH_MULTI_TENANCY ?? "").trim().toLowerCase();
  if (value !== "" && value !== "true" && value !== "false") {
    throw new Error("DASH_MULTI_TENANCY must be true or false");
  }
  if (value === "false") return false;
  if (process.env.NODE_ENV !== "production") return true;
  if (value === "") return false;
  if (!demoEnvironmentOn()) {
    throw new Error("DASH_MULTI_TENANCY=true is not available in production yet. Set DASH_MULTI_TENANCY=false.");
  }
  return true;
}

/**
 * True when a person must prove their email address before sign-in. Invitations
 * then go by email. Multi-tenant mode always needs this. An install with one
 * organization can turn it on with `DASH_EMAIL_VERIFICATION=true`.
 */
export function emailVerificationEnabled(): boolean {
  if (multiTenancyEnabled()) return true;
  const value = (process.env.DASH_EMAIL_VERIFICATION ?? "").trim().toLowerCase();
  if (value !== "" && value !== "true" && value !== "false") {
    throw new Error("DASH_EMAIL_VERIFICATION must be true or false");
  }
  return value === "true";
}

/** True when a reverse proxy overwrites the forwarded headers. Multi-tenant mode ignores them otherwise. */
export function trustsProxy(): boolean {
  return (process.env.DASH_TRUST_PROXY ?? "").trim().toLowerCase() === "true";
}

export function getEnv() {
  const { settings, data } = databaseTargets();
  return {
    secret: requiredSecret(),
    mongoUri: settings.uri,
    databaseName: settings.name,
    authSource: settings.authSource,
    dataDatabase: data,
    multiTenancy: multiTenancyEnabled(),
    demoEnvironment: demoEnvironmentOn(),
    isProduction: process.env.NODE_ENV === "production",
  };
}
