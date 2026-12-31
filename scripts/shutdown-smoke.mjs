#!/usr/bin/env node
// Start the built @dash/web server, open the app database and one cached
// data source adapter, then send SIGTERM. The process must exit by itself.
//
// Cloudflare sends SIGTERM when the container sleeps or a new version rolls out.
// If the process stays alive after the HTTP listener closes, the Worker proxies
// each request to a closed port and returns "Error proxying request to container".
//
// Usage: pnpm --filter @dash/web build && pnpm test:services:start && pnpm test:shutdown

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const entry = `${root}packages/web/.output/server/index.mjs`;
const { MongoClient } = createRequire(`${root}packages/web/package.json`)("mongodb");

// Less than FORCED_EXIT_MS in packages/web/src/server/shutdown.ts, so a forced exit fails the check.
const EXIT_LIMIT_MS = 8_000;
const START_LIMIT_MS = 30_000;

const mongoHost = process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1";
const mongoPort = process.env.DASH_TEST_MONGODB_PORT ?? "27029";
const mongoUser = process.env.DASH_TEST_MONGODB_USER ?? "dash";
const mongoPassword = process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash";
const authSource = process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin";
const database = `dash_shutdown_${randomBytes(4).toString("hex")}`;
// Dash refuses its own database as a data source.
const sourceDatabase = `${database}_source`;
const credentials = `${encodeURIComponent(mongoUser)}:${encodeURIComponent(mongoPassword)}`;
const uriOf = (name, host) => `mongodb://${credentials}@${host}/${name}?authSource=${encodeURIComponent(authSource)}`;
const mongoUri = uriOf(database, `${mongoHost}:${mongoPort}`);
const inviteToken = randomBytes(32).toString("base64url");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Start a server on a free port, and return the port and a function that stops it. */
async function listen(server, host) {
  const open = new Set();
  server.on("connection", (socket) => open.add(socket.on("close", () => open.delete(socket))));
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, host, resolve));
  return {
    port: server.address().port,
    stop: () => {
      server.close();
      for (const socket of open) socket.destroy();
    },
  };
}

/** In production, a data source cannot use a loopback address. This relay gives MongoDB a private one. */
function mongoRelay() {
  return net.createServer((client) => {
    const server = net.connect(Number(mongoPort), mongoHost);
    client.on("error", () => server.destroy()).pipe(server);
    server.on("error", () => client.destroy()).pipe(client);
  });
}

/** Confirm the email of the owner, and open a private range. A System Admin can do both. */
async function prepareOwner(range) {
  const client = await new MongoClient(mongoUri).connect();
  try {
    await client.db(database).collection("accounts").updateOne({}, { $set: { emailVerifiedAt: new Date().toISOString() } });
    await client.db(database).collection("organizations").updateOne({}, { $set: { privateRanges: [range] } });
  } finally {
    await client.close();
  }
}

async function expectStatus(response, status, step) {
  if (response.status !== status) {
    throw new Error(`${step}: expected HTTP ${status}, received ${response.status}: ${await response.text()}`);
  }
}

async function dropDatabases() {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  try {
    await client.connect();
    for (const name of [database, sourceDatabase]) await client.db(name).dropDatabase();
  } finally {
    await client.close();
  }
}

async function main() {
  if (!existsSync(entry)) {
    throw new Error(`${entry} does not exist. Run "pnpm --filter @dash/web build" first.`);
  }
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const output = [];
  const address = Object.values(networkInterfaces())
    .flat()
    .find((item) => item.family === "IPv4" && /^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(item.address))?.address;
  if (!address) throw new Error("This computer has no private IPv4 address.");
  const relay = await listen(mongoRelay(), address);
  const server = spawn(process.execPath, [entry], {
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: String(port),
      NITRO_HOST: "127.0.0.1",
      NITRO_PORT: String(port),
      DASH_SECRET: `shutdown-smoke-${randomBytes(16).toString("hex")}`,
      DASH_PUBLIC_URL: "https://dash.test",
      DASH_TRUST_PROXY: "true",
      EMAIL_FROM: "dash@dash.test",
      RESEND_API_KEY: "smoke",
      // The connection guard refuses this address, so the check sends no email.
      RESEND_BASE_URL: "http://127.0.0.1:9",
      // The owner invite makes the first organization and its admin.
      DASH_CLOUD_MANAGED: "true",
      DASH_OWNER_INVITE_HASH: createHash("sha256").update(inviteToken).digest("hex"),
      DASH_OWNER_INVITE_EXPIRES_AT: new Date(Date.now() + 10 * 60_000).toISOString(),
      MONGODB_URI: mongoUri,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (chunk) => output.push(chunk));
  server.stderr.on("data", (chunk) => output.push(chunk));
  const exited = new Promise((resolve) => {
    server.once("exit", (code, signal) => resolve({ code, signal }));
  });

  try {
    const startedAt = Date.now();
    while (!(await canConnect(port))) {
      if (Date.now() - startedAt > START_LIMIT_MS || server.exitCode !== null) {
        throw new Error(`The server did not listen on port ${port}.`);
      }
      await sleep(200);
    }

    const proxied = { "x-forwarded-host": "dash.test", "x-forwarded-proto": "https" };
    const get = (path, headers) => fetch(`${base}${path}`, { headers: { ...proxied, ...headers } });
    const post = (path, body, headers = {}) =>
      fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://dash.test", ...proxied, ...headers },
        body: JSON.stringify(body),
      });
    const password = "shutdown-smoke";
    const owner = await post("/api/auth/owner-invite", { token: inviteToken, email: "smoke@example.com", password, name: "Smoke" });
    // The server made the account and the organization, and then it could not send the email.
    await expectStatus(owner, 502, "claim the owner invite");
    await prepareOwner(`${address}/32`);
    const login = await post("/api/auth/login", { email: "smoke@example.com", password });
    await expectStatus(login, 200, "sign in");
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("sign in: no session cookie");
    const list = await get("/api/account/organizations", { cookie });
    await expectStatus(list, 200, "list the organizations");
    const { organizations } = await list.json();
    const headers = { cookie, "x-dash-organization-id": organizations[0].id };

    const config = { kind: "mongodb", connectionString: uriOf(sourceDatabase, `${address}:${relay.port}`) };
    const create = await post("/api/data-sources", { name: "Shutdown smoke", config }, headers);
    await expectStatus(create, 201, "create a MongoDB data source");
    const { dataSource } = await create.json();

    // The schema request opens an adapter that the registry keeps in its cache.
    const schema = await get(`/api/data-sources/${dataSource.id}/schema`, headers);
    await expectStatus(schema, 200, "read the data source schema");

    const signalledAt = Date.now();
    server.kill("SIGTERM");
    const result = await Promise.race([exited, sleep(EXIT_LIMIT_MS).then(() => undefined)]);
    if (!result) {
      throw new Error(`The server was still running ${EXIT_LIMIT_MS} ms after SIGTERM.`);
    }
    if (result.code !== 0) {
      throw new Error(`The server exited with code ${result.code} and signal ${result.signal} after SIGTERM.`);
    }
    console.log(`The server exited with code 0, ${Date.now() - signalledAt} ms after SIGTERM.`);
  } catch (error) {
    console.error(Buffer.concat(output).toString());
    throw error;
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill("SIGKILL");
      await exited;
    }
    relay.stop();
    await dropDatabases();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
