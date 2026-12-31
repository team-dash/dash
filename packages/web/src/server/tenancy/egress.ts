import dns from "node:dns";
import http from "node:http";
import net from "node:net";
import { currentOrganization } from "./context.ts";
import { inPrivateRanges } from "./private-ranges.ts";

/** Address ranges that are not on the public internet, in CIDR notation. */
const PRIVATE_RANGES = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  // The platform endpoint of Azure has a public address.
  "168.63.129.16/32",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/96",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "2001::/32",
  "2002::/16",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
];

interface EgressState {
  installed: boolean;
  /** For each port, the addresses of the servers that hold the Dash databases. A block list compares each spelling. */
  own: Map<number, net.BlockList>;
  /** Only the MongoDB client of Dash has this function. The guard compares it by identity. */
  appLookup: net.LookupFunction;
}

/** The guard state is on `globalThis`, because the built server has two copies of this module. */
const STATE = Symbol.for("dash.tenancy.egress");
const DISPATCHER = Symbol.for("undici.globalDispatcher.1");

function state(): EgressState {
  const store = globalThis as typeof globalThis & { [STATE]?: EgressState };
  store[STATE] ??= {
    installed: false,
    own: new Map(),
    appLookup: (hostname, options, callback) => dns.lookup(hostname, options, callback),
  };
  return store[STATE];
}

const privateRanges = new net.BlockList();
const loopback = new net.BlockList();
for (const range of PRIVATE_RANGES) {
  const [address, prefix] = range.split("/");
  privateRanges.addSubnet(address!, Number(prefix), net.isIP(address!) === 6 ? "ipv6" : "ipv4");
}
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

export class EgressBlockedError extends Error {
  readonly code = "EGRESS_BLOCKED";

  constructor(target: string) {
    super(`Dash does not connect to ${target}. The address is private or is not allowed.`);
    this.name = "EgressBlockedError";
  }
}

/** True when an address is on a private network, also in development. */
export function onPrivateNetwork(address: string): boolean {
  const ip = address.split("%")[0]!;
  return privateRanges.check(ip, net.isIP(ip) === 6 ? "ipv6" : "ipv4");
}

/** True when a connection for an organization can go to this address. */
export function egressAllowed(address: string, port: number): boolean {
  const ip = address.split("%")[0]!;
  const version = net.isIP(ip);
  if (version === 0) return false;
  const family = version === 6 ? "ipv6" : "ipv4";
  // The documented local setup keeps its sample sources on loopback.
  if (process.env.NODE_ENV !== "production" && loopback.check(ip, family)) return true;
  // The servers of the Dash databases stay closed, also in a range that a System Admin opened.
  if (state().own.get(port)?.check(ip, family)) return false;
  return !privateRanges.check(ip, family) || inPrivateRanges(currentOrganization()?.privateRanges, ip, family);
}

/** The lookup function for the MongoDB client of Dash. It lets that client reach a private address. */
export function appDatabaseLookup(): net.LookupFunction {
  return state().appLookup;
}

type ConnectOptions = Partial<net.TcpSocketConnectOpts & net.IpcSocketConnectOpts>;

/** Read the arguments of `socket.connect`. Node also passes them in one array when it calls itself. */
function connectArguments(args: unknown[]): [ConnectOptions, (() => void) | undefined] {
  const list = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const [first, second] = list;
  const callback = list.find((item) => typeof item === "function") as (() => void) | undefined;
  // A copy, so that the caller cannot change the target after the check.
  if (first !== null && typeof first === "object") return [{ ...first }, callback];
  if (typeof first === "string" && !/^\d+$/.test(first)) return [{ path: first }, callback];
  return [{ port: Number(first), ...(typeof second === "string" ? { host: second } : {}) }, callback];
}

function recordOwnAddress(address: string, port: number): void {
  const { own } = state();
  const list = own.get(port) ?? new net.BlockList();
  own.set(port, list);
  const ip = address.split("%")[0]!.replace(/^::ffff:(?=[\d.]+$)/i, "");
  if (net.isIP(ip)) list.addAddress(ip, net.isIP(ip) === 6 ? "ipv6" : "ipv4");
}

function guardSockets(): void {
  const connect = net.Socket.prototype.connect as (this: net.Socket, ...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function guarded(this: net.Socket, ...args: unknown[]) {
    const [options, callback] = connectArguments(args);
    if (options.lookup === state().appLookup) {
      // Record each address of the name. The socket uses only one of them.
      options.lookup = (hostname, lookupOptions, done) =>
        dns.lookup(hostname, lookupOptions, (error, address, family) => {
          const addresses = Array.isArray(address) ? address.map((item) => item.address) : [address];
          if (!error) for (const item of addresses) recordOwnAddress(item, Number(options.port));
          done(error, address, family);
        });
      if (options.host) recordOwnAddress(options.host, Number(options.port));
      return connect.call(this, options, callback);
    }
    const refuse = (target: string) => {
      process.nextTick(() => this.destroy(new EgressBlockedError(target)));
      return this;
    };
    if (options.path) return refuse("a local socket");
    const host = options.host || "localhost";
    const port = Number(options.port);
    if (net.isIP(host.split("%")[0]!)) {
      return egressAllowed(host, port) ? connect.call(this, options, callback) : refuse(`${host}:${port}`);
    }
    const lookup = options.lookup ?? (dns.lookup as unknown as net.LookupFunction);
    // The socket connects to the addresses that this function checked. A second DNS answer has no effect.
    options.lookup = (hostname, lookupOptions, done) =>
      lookup(hostname, lookupOptions, (error, address, family) => {
        if (error) return done(error, address, family);
        const addresses = Array.isArray(address) ? address.map((item) => item.address) : [address];
        return addresses.length > 0 && addresses.every((item) => egressAllowed(item, port))
          ? done(null, address, family)
          : done(new EgressBlockedError(`${hostname}:${port}`), address, family);
      });
    return connect.call(this, options, callback);
  } as typeof net.Socket.prototype.connect;
}

type Dispatcher = { dispatch(options: unknown, handler: unknown): boolean };

/** The key has the private ranges, so an open connection has no use after a System Admin closes a range. */
function poolKey(): string {
  const organization = currentOrganization();
  return organization ? [organization.id, ...(organization.privateRanges ?? [])].join(" ") : "none";
}

/**
 * The guard checks a connection when it opens. Node keeps an idle connection
 * and shares it, so each organization needs its own pools.
 */
function splitPools(): void {
  type Options = Parameters<http.Agent["getName"]>[0];
  type GetName = (this: http.Agent, options?: Options) => string;
  // `https.Agent` calls this function too.
  const getName = http.Agent.prototype.getName as GetName;
  http.Agent.prototype.getName = function named(this: http.Agent, options?: Options) {
    return `${poolKey()}|${getName.call(this, options)}`;
  };

  // The first call to `fetch` loads undici, and undici sets its shared dispatcher.
  void fetch("data:,").catch(() => undefined);
  const store = globalThis as unknown as Record<symbol, Dispatcher | undefined>;
  const shared = store[DISPATCHER];
  if (!shared) throw new Error("Dash cannot split the connection pools of fetch on this Node.js version");
  const Agent = shared.constructor as new () => Dispatcher;
  const pools = new Map<string, Dispatcher>();
  store[DISPATCHER] = new Proxy(shared, {
    get(target, property) {
      if (property !== "dispatch") return Reflect.get(target, property, target) as unknown;
      return (options: unknown, handler: unknown) => {
        const key = poolKey();
        let pool = pools.get(key);
        if (!pool) {
          pool = new Agent();
          pools.set(key, pool);
        }
        return pool.dispatch(options, handler);
      };
    },
  });
}

/** Start the connection guard for this process. A second call changes nothing. */
export function installEgressGuard(): void {
  const current = state();
  if (current.installed) return;
  current.installed = true;
  guardSockets();
  splitPools();
}

export function egressGuardInstalled(): boolean {
  return state().installed;
}
