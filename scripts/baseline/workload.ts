import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const requireFromWeb = createRequire(new URL("../../packages/web/package.json", import.meta.url));

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

function assertLoopback(host: string, label: string): void {
  const name = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!LOOPBACK.has(name)) {
    throw new Error(`${label} is not a local host.`);
  }
}

function redact(text: string): string {
  return text.replace(/\/\/[^@\s/]+@/g, "//").replace(/password[=:][^\s&]+/gi, "password");
}

function failText(error: unknown): string {
  if (error instanceof Error) return redact(error.message);
  return redact(String(error));
}

function percentile(samples: number[], p: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round(sorted[index] ?? 0);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function mean(samples: number[]): number | null {
  if (samples.length === 0) return null;
  return round(samples.reduce((sum, value) => sum + value, 0) / samples.length);
}

function memoryNow() {
  const mem = process.memoryUsage();
  const text = readFileSync("/proc/self/status", "utf8");
  const rss = Number(/VmRSS:\s+(\d+)/.exec(text)?.[1] ?? 0);
  const hwm = Number(/VmHWM:\s+(\d+)/.exec(text)?.[1] ?? 0);
  return {
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    externalBytes: mem.external,
    arrayBuffersBytes: mem.arrayBuffers,
    nativeBytes: mem.external + mem.arrayBuffers,
    vmRssKiB: rss,
    vmHwmKiB: hwm,
  };
}

function dirBytes(dir: string): number {
  let total = 0;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const path = join(dir, name);
    try {
      const stat = statSync(path);
      if (stat.isDirectory()) total += dirBytes(path);
      else total += stat.size;
    } catch {
      // A spill file can disappear while DuckDB removes it.
    }
  }
  return total;
}

function readLimits() {
  const cgroup = readFileSync("/proc/self/cgroup", "utf8").trim().split("\n").at(-1) ?? "";
  const path = cgroup.slice(cgroup.indexOf(":") + 1).replace(/^[^:]*:/, "");
  const relative = path.startsWith("/") ? path : `/${path}`;
  const dir = relative === "/" ? "/sys/fs/cgroup" : `/sys/fs/cgroup${relative}`;
  const read = (file: string) => {
    try {
      return readFileSync(join(dir, file), "utf8").trim();
    } catch {
      return null;
    }
  };
  return { cgroup: relative, cpuMax: read("cpu.max"), memoryMax: read("memory.max") };
}

interface RouteStats {
  samplesMs: number[];
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

function summarize(samples: number[]): RouteStats {
  return { samplesMs: samples.map(round), p50: percentile(samples, 50), p95: percentile(samples, 95), p99: percentile(samples, 99) };
}

async function timeCall(fn: () => Promise<void>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

const reportPath = process.env.BASELINE_OUT ?? "/tmp/dash-baseline/result.json";
mkdirSync(join(reportPath, ".."), { recursive: true });
const spillRoot = process.env.TMPDIR ?? "/tmp";
mkdirSync(spillRoot, { recursive: true });

const report: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  environment: {},
  runs: [] as unknown[],
  notes: [] as string[],
};

function save(): void {
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

async function main(): Promise<void> {
  const mongoHost = process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1";
  const pgHost = process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1";
  const myHost = process.env.DASH_TEST_MYSQL_HOST ?? "127.0.0.1";
  assertLoopback(mongoHost, "MongoDB");
  assertLoopback(pgHost, "Postgres");
  assertLoopback(myHost, "MySQL");

  const pgPort = Number(process.env.DASH_TEST_POSTGRES_PORT ?? 54329);
  const myPort = Number(process.env.DASH_TEST_MYSQL_PORT ?? 33029);
  const mongoPort = process.env.DASH_TEST_MONGODB_PORT ?? "27029";
  const pgUser = process.env.DASH_TEST_POSTGRES_USER ?? "dash";
  const pgPassword = process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash";
  const pgDatabase = process.env.DASH_TEST_POSTGRES_DATABASE ?? "dash";
  const myUser = process.env.DASH_TEST_MYSQL_USER ?? "dash";
  const myPassword = process.env.DASH_TEST_MYSQL_PASSWORD ?? "dash";
  const myDatabase = process.env.DASH_TEST_MYSQL_DATABASE ?? "dash";
  const runs = Number(process.env.BASELINE_RUNS ?? 3);
  const samples = Number(process.env.BASELINE_SAMPLES ?? 20);

  process.env.DASH_SECRET ??= "baseline-local-secret";
  process.env.DEMO_ENVIRONMENT = "false";
  process.env.NODE_ENV = "test";
  delete process.env.DASH_REFRESH_DISABLED;

  report.environment = {
    limitMode: process.env.BASELINE_LIMIT_MODE ?? "unconstrained",
    requestedCpu: process.env.BASELINE_CPU ?? null,
    requestedMemory: process.env.BASELINE_MEMORY ?? null,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cgroup: readLimits(),
    databases: {
      postgres: { host: pgHost, port: pgPort, database: pgDatabase },
      mysql: { host: myHost, port: myPort, database: myDatabase },
      mongodb: { host: mongoHost, port: Number(mongoPort) },
    },
    wrangler: {
      file: "wrangler.jsonc",
      instanceType: "basic",
      statedCpu: "0.25",
      statedMemory: "1GiB",
      statedDisk: "4GB",
    },
    diskQuotaEnforced: false,
    syntheticDataOnly: true,
    hostedCalls: 0,
    estimatedCostUsd: 0,
  };
  save();

  const pgPackage = requireFromWeb("pg") as { Pool: new (config: Record<string, unknown>) => PgPool };
  const mysql = requireFromWeb("mysql2/promise") as {
    createPool: (config: Record<string, unknown>) => MyPool;
  };
  const pgPool = new pgPackage.Pool({
    host: pgHost,
    port: pgPort,
    user: pgUser,
    password: pgPassword,
    database: pgDatabase,
    max: 2,
  });
  const myPool = mysql.createPool({
    host: myHost,
    port: myPort,
    user: myUser,
    password: myPassword,
    database: myDatabase,
    connectionLimit: 2,
  });

  try {
    await seedPostgres(pgPool);
    await seedMysql(myPool);
  } finally {
    await pgPool.end();
    await myPool.end();
  }

  const app = await import("../../packages/web/src/server/auth.ts");
  const db = await import("../../packages/web/src/server/db.ts");
  const sources = await import("../../packages/web/src/server/services/data-sources.ts");
  const datasets = await import("../../packages/web/src/server/services/datasets.ts");
  const dashboards = await import("../../packages/web/src/server/services/dashboards.ts");
  const workspaces = await import("../../packages/web/src/server/services/workspaces.ts");
  const registry = await import("../../packages/web/src/server/adapters/registry.ts");
  const mergeServices = await import("../../packages/web/src/merge/services.ts");
  const mergeTools = await import("../../packages/web/src/merge/tools.ts");
  const datasetIndex = await import("../../packages/web/src/routes/api/datasets.index.ts");
  const datasetItem = await import("../../packages/web/src/routes/api/datasets.$id.ts");
  const dashboardIndex = await import("../../packages/web/src/routes/api/dashboards.index.ts");
  const dashboardItem = await import("../../packages/web/src/routes/api/dashboards.$id.ts");
  const pgAdapter = await import("../../packages/postgres-adapter/src/adapter.ts");
  const myAdapter = await import("../../packages/mysql-adapter/src/adapter.ts");

  const counters = { postgresCalls: 0, mysqlCalls: 0, bytesRead: 0 };
  instrument(pgAdapter.PostgresAdapter, counters, "postgresCalls");
  instrument(myAdapter.MysqlAdapter, counters, "mysqlCalls");

  for (let index = 1; index <= runs; index += 1) {
    const run: Record<string, unknown> = { index, routes: {}, merges: {}, mongo: {} };
    (report.runs as unknown[]).push(run);
    const database = `dash_baseline_${randomBytes(4).toString("hex")}`;
    process.env.MONGODB_URI = mongoUri(mongoHost, mongoPort, database);
    await db.closeDb();
    try {
      const user = await app.createUser({
        email: `baseline-${index}@example.com`,
        name: "Baseline",
        password: "password123",
        role: "admin",
      });
      const workspaceId = await workspaces.ensurePersonalWorkspace(user.id);
      const session = await app.createSession(user.id);
      const postgres = await sources.createDataSource({
        name: "Baseline Postgres",
        description: "Synthetic rows",
        config: {
          kind: "postgres",
          host: pgHost,
          port: pgPort,
          database: pgDatabase,
          user: pgUser,
          password: pgPassword,
          ssl: false,
        },
        createdBy: user.id,
      });
      const mysqlSource = await sources.createDataSource({
        name: "Baseline MySQL",
        description: "Synthetic rows",
        config: {
          kind: "mysql",
          host: myHost,
          port: myPort,
          database: myDatabase,
          user: myUser,
          password: myPassword,
          ssl: false,
        },
        createdBy: user.id,
      });
      const imported = await datasets.importMergedDataset({
        workspaceId,
        createdBy: user.id,
        origin: "http://127.0.0.1",
        payload: smallPayload(postgres.id, mysqlSource.id),
      });
      const board = await dashboards.createDashboard({
        workspaceId,
        name: "Baseline board",
        description: "Synthetic",
        widgets: [],
        createdBy: user.id,
      });

      const listTimes: number[] = [];
      const readTimes: number[] = [];
      const boardListTimes: number[] = [];
      const boardGetTimes: number[] = [];
      const pingTimes: number[] = [];
      for (let sample = 0; sample < samples; sample += 1) {
        listTimes.push(await timeCall(() => callRoute(datasetIndex.Route, "GET", session, workspaceId)));
        readTimes.push(
          await timeCall(() => callRoute(datasetItem.Route, "GET", session, workspaceId, imported.id)),
        );
        boardListTimes.push(await timeCall(() => callRoute(dashboardIndex.Route, "GET", session, workspaceId)));
        boardGetTimes.push(
          await timeCall(() => callRoute(dashboardItem.Route, "GET", session, workspaceId, board.id)),
        );
        const pingStart = performance.now();
        await (await db.getDb()).command({ ping: 1 });
        pingTimes.push(performance.now() - pingStart);
      }
      run.routes = {
        datasetList: summarize(listTimes),
        datasetRead: summarize(readTimes),
        dashboardList: summarize(boardListTimes),
        dashboardGet: summarize(boardGetTimes),
      };
      run.mongo = { ping: summarize(pingTimes) };
      run.memoryAfterRoutes = memoryNow();

      const tools = mergeTools.createMergeTools({
        ...mergeServices.mergeServices({
          workspaceId,
          userId: user.id,
          origin: "http://127.0.0.1",
          canEdit: true,
          canManage: true,
        }),
        datasetUrl: (datasetId: string) => `http://127.0.0.1/datasets/${datasetId}`,
      });
      run.merges = {
        rows10k: await measureMerge(tools, postgres.id, mysqlSource.id, "10k", index, counters, db),
        rows100k: await measureMerge(tools, postgres.id, mysqlSource.id, "100k", index, counters, db),
      };
      const merges = run.merges as { rows10k?: { ok?: boolean }; rows100k?: { ok?: boolean } };
      run.memoryAfterMerges = memoryNow();
      run.ok = merges.rows10k?.ok === true && merges.rows100k?.ok === true;
    } catch (error) {
      run.ok = false;
      run.error = failText(error);
    } finally {
      await registry.closeAdapters().catch(() => undefined);
      await db.dropDb().catch(() => undefined);
      await db.closeDb().catch(() => undefined);
      save();
    }
  }

  report.summary = summarizeRuns(report.runs as Array<Record<string, unknown>>);
  report.notes = [
    "The large merge loads 99000 rows. A source that fills the 100000 row cap fails.",
    "Spill is the peak extra bytes in the temp directory during the merge.",
    "Route time includes MongoDB. The ping time is separate.",
    "The estimated cost is 0. This run does not call a paid service.",
  ];
  report.finishedAt = new Date().toISOString();
  save();
  await dropSeed();
}

function mongoUri(host: string, port: string, database: string): string {
  const user = process.env.DASH_TEST_MONGODB_USER ?? "dash";
  const password = process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash";
  const authSource = process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin";
  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}?authSource=${encodeURIComponent(authSource)}`;
}

const SEED_TABLES = [
  "dash_baseline_accounts_10k",
  "dash_baseline_accounts_100k",
  "dash_baseline_orders_10k",
  "dash_baseline_orders_100k",
];

async function dropSeed(): Promise<void> {
  const pgPackage = requireFromWeb("pg") as { Pool: new (config: Record<string, unknown>) => PgPool };
  const mysql = requireFromWeb("mysql2/promise") as { createPool: (config: Record<string, unknown>) => MyPool };
  const pgPool = new pgPackage.Pool({
    host: process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1",
    port: Number(process.env.DASH_TEST_POSTGRES_PORT ?? 54329),
    user: process.env.DASH_TEST_POSTGRES_USER ?? "dash",
    password: process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash",
    database: process.env.DASH_TEST_POSTGRES_DATABASE ?? "dash",
    max: 1,
  });
  const myPool = mysql.createPool({
    host: process.env.DASH_TEST_MYSQL_HOST ?? "127.0.0.1",
    port: Number(process.env.DASH_TEST_MYSQL_PORT ?? 33029),
    user: process.env.DASH_TEST_MYSQL_USER ?? "dash",
    password: process.env.DASH_TEST_MYSQL_PASSWORD ?? "dash",
    database: process.env.DASH_TEST_MYSQL_DATABASE ?? "dash",
    connectionLimit: 1,
  });
  try {
    for (const table of SEED_TABLES) {
      if (!/^[a-z0-9_]+$/.test(table)) continue;
      if (table.includes("accounts")) await pgPool.query(`DROP TABLE IF EXISTS ${table}`);
      if (table.includes("orders")) await myPool.query(`DROP TABLE IF EXISTS ${table}`);
    }
  } finally {
    await pgPool.end().catch(() => undefined);
    await myPool.end().catch(() => undefined);
  }
}

async function seedPostgres(pool: PgPool): Promise<void> {
  await seedTable(pool, "dash_baseline_accounts_10k", 10_000, "pg");
  await seedTable(pool, "dash_baseline_accounts_100k", 99_000, "pg");
}

async function seedMysql(pool: MyPool): Promise<void> {
  await seedTable(pool, "dash_baseline_orders_10k", 10_000, "my");
  await seedTable(pool, "dash_baseline_orders_100k", 99_000, "my");
}

async function seedTable(pool: PgPool | MyPool, table: string, rows: number, kind: "pg" | "my"): Promise<void> {
  if (!/^[a-z0-9_]+$/.test(table)) throw new Error("The table name is not valid.");
  if (kind === "pg") {
    const pg = pool as PgPool;
    await pg.query(`DROP TABLE IF EXISTS ${table}`);
    await pg.query(
      `CREATE TABLE ${table} (account_id integer PRIMARY KEY, name text NOT NULL, region text NOT NULL, total integer NOT NULL)`,
    );
  } else {
    const my = pool as MyPool;
    await my.query(`DROP TABLE IF EXISTS ${table}`);
    await my.query(
      `CREATE TABLE ${table} (account_id integer PRIMARY KEY, name varchar(64) NOT NULL, region varchar(16) NOT NULL, total integer NOT NULL)`,
    );
  }
  const batch = 1_000;
  for (let start = 0; start < rows; start += batch) {
    const count = Math.min(batch, rows - start);
    const params: Array<number | string> = [];
    const tuples: string[] = [];
    for (let offset = 0; offset < count; offset += 1) {
      const id = start + offset + 1;
      const base = kind === "pg" ? offset * 4 : offset;
      if (kind === "pg") {
        tuples.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4})`);
      } else {
        tuples.push("(?, ?, ?, ?)");
      }
      params.push(id, `account-${id}`, id % 2 === 0 ? "east" : "west", id);
    }
    const sql = `INSERT INTO ${table} (account_id, name, region, total) VALUES ${tuples.join(",")}`;
    await pool.query(sql, params);
  }
}

function smallPayload(leftId: string, rightId: string) {
  return {
    name: "Baseline sample",
    description: "Two synthetic rows",
    prompt: "Sample",
    spec: specFor(leftId, rightId, "10k"),
    schema: [
      { name: "account_id", type: "integer", nullable: false },
      { name: "name", type: "text", nullable: false },
      { name: "total", type: "integer", nullable: false },
    ],
    rows: [
      { account_id: 1, name: "account-1", total: 1 },
      { account_id: 2, name: "account-2", total: 2 },
    ],
  };
}

function specFor(leftId: string, rightId: string, size: "10k" | "100k") {
  const suffix = size === "10k" ? "10k" : "100k";
  return {
    sourceA: { dataSourceId: leftId, resource: `public.dash_baseline_accounts_${suffix}` },
    sourceB: { dataSourceId: rightId, resource: `dash.dash_baseline_orders_${suffix}` },
    joinType: "inner" as const,
    keys: [{ left: "account_id", right: "account_id" }],
    columns: [
      { output: "account_id", source: "a" as const, column: "account_id" },
      { output: "name", source: "a" as const, column: "name" },
      { output: "total", source: "b" as const, column: "total" },
    ],
    engine: "duckdb" as const,
  };
}

async function callRoute(route: any, method: string, session: string, workspaceId: string, id = ""): Promise<void> {
  const handler = route.options.server?.handlers?.[method];
  if (!handler) throw new Error("The route has no handler.");
  const headers = new Headers();
  headers.set("cookie", `dash_session=${encodeURIComponent(session)}`);
  headers.set("x-dash-workspace-id", workspaceId);
  const response = await handler({
    request: new Request("http://127.0.0.1/baseline", { method, headers }),
    params: { id },
  });
  if (response.status !== 200) {
    throw new Error(`The route returned ${response.status}.`);
  }
  await response.text();
}

interface Counters {
  postgresCalls: number;
  mysqlCalls: number;
  bytesRead: number;
}

function instrument(adapter: any, counters: Counters, callKey: "postgresCalls" | "mysqlCalls"): void {
  const originalQuery = adapter.prototype.query;
  const originalSchema = adapter.prototype.introspectSchema;
  adapter.prototype.query = async function (input: unknown) {
    counters[callKey] += 1;
    const result = await originalQuery.call(this, input);
    counters.bytesRead += Buffer.byteLength(JSON.stringify(result.rows));
    return result;
  };
  adapter.prototype.introspectSchema = async function () {
    counters[callKey] += 1;
    const result = await originalSchema.call(this);
    counters.bytesRead += Buffer.byteLength(JSON.stringify(result));
    return result;
  };
}

async function measureMerge(
  tools: any,
  leftId: string,
  rightId: string,
  size: "10k" | "100k",
  run: number,
  counters: Counters,
  db: any,
): Promise<Record<string, unknown>> {
  const before = { ...counters };
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();
  const spillBase = dirBytes(spillRoot);
  let peakSpill = 0;
  const timer = setInterval(() => {
    peakSpill = Math.max(peakSpill, Math.max(0, dirBytes(spillRoot) - spillBase));
  }, 20);
  try {
    const proposed = await tools.proposeMerge({ spec: specFor(leftId, rightId, size), name: `Baseline ${size} ${run}` });
    if (!proposed.ok || !proposed.proposalId) {
      return { ok: false, phase: "propose_merge", code: proposed.code, message: proposed.message, memory: memoryNow() };
    }
    const ran = await tools.runMerge({ proposalId: proposed.proposalId, confirmed: true });
    if (!ran.ok || !ran.datasetId) {
      return {
        ok: false,
        phase: "run_merge",
        code: ran.code,
        message: ran.message,
        proposeEngine: proposed.engine,
        proposeFallback: proposed.engineFallback,
        memory: memoryNow(),
      };
    }
    const chunks = await (await db.datasetRows()).find({ datasetId: ran.datasetId }).toArray();
    let bytesWritten = 0;
    for (const chunk of chunks) bytesWritten += Buffer.byteLength(JSON.stringify(chunk.rows));
    const cpu = process.cpuUsage(cpuStart);
    peakSpill = Math.max(peakSpill, Math.max(0, dirBytes(spillRoot) - spillBase));
    return {
      ok: true,
      inputRows: size === "10k" ? 10_000 : 99_000,
      proposeEngine: proposed.engine,
      proposeFallback: proposed.engineFallback,
      runEngine: ran.engine,
      runFallback: ran.engineFallback,
      rowCount: ran.rowCount,
      wallMs: round(performance.now() - wallStart),
      cpuUserMs: round(cpu.user / 1000),
      cpuSystemMs: round(cpu.system / 1000),
      providerCalls: counters.postgresCalls + counters.mysqlCalls - before.postgresCalls - before.mysqlCalls,
      postgresCalls: counters.postgresCalls - before.postgresCalls,
      mysqlCalls: counters.mysqlCalls - before.mysqlCalls,
      bytesRead: counters.bytesRead - before.bytesRead,
      bytesWritten,
      peakSpillBytes: peakSpill,
      memory: memoryNow(),
    };
  } catch (error) {
    return { ok: false, phase: "merge", message: failText(error), memory: memoryNow() };
  } finally {
    clearInterval(timer);
  }
}

function summarizeRuns(runs: Array<Record<string, unknown>>) {
  const routes = ["datasetList", "datasetRead", "dashboardList", "dashboardGet"] as const;
  const summary: Record<string, unknown> = {};
  for (const route of routes) {
    const p95: number[] = [];
    const p99: number[] = [];
    for (const run of runs) {
      const stats = (run.routes as Record<string, RouteStats> | undefined)?.[route];
      if (stats?.p95 != null) p95.push(stats.p95);
      if (stats?.p99 != null) p99.push(stats.p99);
    }
    summary[route] = { p95, p95Mean: mean(p95), p95Min: p95.length ? Math.min(...p95) : null, p95Max: p95.length ? Math.max(...p95) : null, p99, p99Mean: mean(p99) };
  }
  return { routes: summary, successfulRuns: runs.filter((run) => run.ok === true).length, runCount: runs.length };
}

interface PgPool {
  query: (text: string, values?: unknown[]) => Promise<unknown>;
  end: () => Promise<void>;
}

interface MyPool {
  query: (text: string, values?: unknown[]) => Promise<unknown>;
  end: () => Promise<void>;
}

main()
  .then(() => {
    const runs = report.runs as Array<{ ok?: boolean }>;
    if (runs.length === 0 || runs.every((run) => run.ok === false)) process.exitCode = 1;
  })
  .catch((error: unknown) => {
    report.fatal = failText(error);
    report.finishedAt = new Date().toISOString();
    save();
    process.exitCode = 1;
    return dropSeed().catch(() => undefined);
  });
