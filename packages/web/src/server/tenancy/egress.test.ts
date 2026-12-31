import dns from "node:dns";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { MongoClient } from "mongodb";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "../db.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { appDatabaseLookup, egressAllowed, installEgressGuard } from "./egress.ts";

let server: http.Server;
let port: number;
/** The client port of each request. Two requests on one connection have the same port. */
let clientPorts: (number | undefined)[] = [];

function organization(name: string): OrganizationRef {
  return { id: name, name, settingsDatabase: name, dataDatabase: name };
}

function connectResult(connect: () => net.Socket): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect();
    socket.once("connect", () => (socket.destroy(), resolve("connected")));
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

function get(agent?: http.Agent): Promise<void> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, agent }, (response) => response.resume().once("end", resolve)).once("error", reject);
  });
}

beforeAll(async () => {
  installEgressGuard();
  server = http.createServer((request, response) => {
    clientPorts.push(request.socket.remotePort);
    response.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
  clientPorts = [];
});

describe("connection guard in production", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.0.10", "169.254.169.254", "100.100.100.200", "0.0.0.0",
    "::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe", "fd00:ec2::254", "fe80::1%eth0", "64:ff9b::a00:1", "2002:a00:1::",
  ])("refuses %s", (address) => {
    vi.stubEnv("NODE_ENV", "production");
    expect(egressAllowed(address, 443)).toBe(false);
  });

  it("accepts public addresses", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(["8.8.8.8", "172.32.0.1", "2606:4700::1111"].map((address) => egressAllowed(address, 443))).toEqual([
      true, true, true,
    ]);
  });

  it("opens a private range only for the organization that an operator gave it to", () => {
    vi.stubEnv("NODE_ENV", "production");
    const acme = {
      ...organization("acme"),
      privateRanges: ["10.20.0.0/16", "100.64.0.0/10", "fd00::/8", "169.254.0.0/16", "0.0.0.0/0"],
    };
    const allowed = (address: string) => runInOrganization(acme, () => egressAllowed(address, 5432));
    expect(["10.20.1.1", "::ffff:10.20.1.1", "100.64.0.9", "fd12::1"].map(allowed)).toEqual([true, true, true, true]);
    // The metadata services and the other private addresses stay closed.
    for (const address of ["10.21.0.1", "100.100.100.200", "fd00:ec2::254", "169.254.169.254", "127.0.0.1"]) {
      expect(allowed(address), address).toBe(false);
    }
    expect(runInOrganization(organization("globex"), () => egressAllowed("10.20.1.1", 5432))).toBe(false);
    expect(egressAllowed("10.20.1.1", 5432)).toBe(false);
  });

  it("checks each way to open a socket, and the address behind a name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const lookup: net.LookupFunction = (_name, options, done) =>
      options.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
    const attempts: Record<string, () => net.Socket> = {
      "port and host": () => net.connect(port, "127.0.0.1"),
      "port only": () => net.connect(port),
      options: () => net.connect({ host: "127.0.0.1", port }),
      name: () => net.connect({ host: "localhost", port }),
      "decimal address": () => net.connect({ host: "2130706433", port }),
      "a name with its own lookup": () => net.connect({ host: "db.example.com", port, lookup }),
      "local socket": () => net.connect("/var/run/docker.sock"),
      "socket method": () => new net.Socket().connect(port, "127.0.0.1"),
    };
    for (const [name, connect] of Object.entries(attempts)) {
      expect(await connectResult(connect), name).toBe("EGRESS_BLOCKED");
    }
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ cause: { code: "EGRESS_BLOCKED" } });
    await expect(get()).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
    expect(clientPorts).toEqual([]);
  });

  it("lets only the MongoDB client of Dash reach the server of Dash", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await useFreshAppDatabase();
    try {
      expect((await (await getDb()).command({ ping: 1 })).ok).toBe(1);
      const other = new MongoClient(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 300 });
      await expect(other.connect()).rejects.toThrow(/does not connect/);
      await other.close();
    } finally {
      await destroyAppDatabase();
    }
  });
});

it("refuses each address of the Dash database server, in each spelling", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const answer = [{ address: "203.0.113.7", family: 4 }, { address: "2600:1f18::1", family: 6 }];
  const spy = vi.spyOn(dns, "lookup").mockImplementation(((_name: string, _options: unknown, done: (...args: unknown[]) => void) => {
    done(null, answer);
    socket.destroy();
  }) as never);
  const socket = new net.Socket();
  try {
    socket.on("error", () => undefined);
    setImmediate(() => socket.connect({ host: "db.example.com", port: 27017, lookup: appDatabaseLookup() }));
    await new Promise((resolve) => socket.once("close", resolve));
  } finally {
    spy.mockRestore();
  }
  const spellings = ["203.0.113.7", "::ffff:203.0.113.7", "::ffff:cb00:7107", "2600:1f18::1", "2600:1F18:0:0:0:0:0:1"];
  expect(spellings.filter((address) => egressAllowed(address, 27017))).toEqual([]);
  expect(egressAllowed("203.0.113.7", 5432)).toBe(true);

  // An operator can open the network of that server, but not the server.
  const own = new net.Socket().on("error", () => undefined);
  own.connect({ host: "10.9.9.9", port: 27017, lookup: appDatabaseLookup() }).destroy();
  const acme = { ...organization("acme"), privateRanges: ["10.0.0.0/8"] };
  const allowed = (target: number) => runInOrganization(acme, () => egressAllowed("10.9.9.9", target));
  expect([allowed(27017), allowed(5432)]).toEqual([false, true]);
});

describe("connection pools", () => {
  it.each([
    ["fetch", async () => void (await (await fetch(`http://127.0.0.1:${port}/`)).text())],
    ["node:http", () => get(http.globalAgent)],
  ])("does not give the idle %s connection of one organization to a different one", async (_name, request) => {
    for (const name of ["one", "one", "two"]) {
      await runInOrganization(organization(name), request);
      // The connection goes back to its pool after the response ends.
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const [first, second, third] = clientPorts;
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("does not use an open connection after an operator changes the private ranges", async () => {
    const request = async () => void (await (await fetch(`http://127.0.0.1:${port}/`)).text());
    for (const privateRanges of [["10.0.0.0/8"], []]) {
      await runInOrganization({ ...organization("one"), privateRanges }, request);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(clientPorts[1]).not.toBe(clientPorts[0]);
  });
});
