import { beforeEach, describe, expect, it, vi } from "vitest";
import { KEEPALIVE_QUERY, KEEPALIVE_SKIPPED, runNeo4jDemoKeepalive } from "./neo4j-demo-keepalive.ts";

const PASSWORD = "super-secret-password";
const HOST = "abcd.databases.neo4j.io";

const driverMock = vi.hoisted(() => {
  const run = vi.fn(async () => ({ records: [{ get: () => ({ toNumber: () => 12 }) }] }));
  const sessionClose = vi.fn(async () => undefined);
  const driverClose = vi.fn(async () => undefined);
  const session = vi.fn(() => ({ run, close: sessionClose }));
  const driver = vi.fn(() => ({ session, close: driverClose }));
  const basic = vi.fn((user: string, password: string) => ({ scheme: "basic", principal: user, credentials: password }));
  return { run, sessionClose, driverClose, session, driver, basic };
});

vi.mock("neo4j-driver", () => ({
  default: {
    driver: driverMock.driver,
    auth: { basic: driverMock.basic },
    session: { READ: "READ", WRITE: "WRITE" },
    isInt: (value: unknown) => Boolean(value && typeof value === "object" && "toNumber" in (value as object)),
  },
}));

function env(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NEO4J_DEMO_URI: `neo4j+s://${HOST}`,
    NEO4J_DEMO_USER: "demo-user",
    NEO4J_DEMO_PASSWORD: PASSWORD,
    ...overrides,
  };
}

function hidden(text: string): void {
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain("neo4j+s://");
  expect(text).not.toContain("@");
}

describe("runNeo4jDemoKeepalive", () => {
  beforeEach(() => {
    driverMock.run.mockReset();
    driverMock.run.mockResolvedValue({ records: [{ get: () => ({ toNumber: () => 12 }) }] });
    driverMock.sessionClose.mockReset();
    driverMock.sessionClose.mockResolvedValue(undefined);
    driverMock.driverClose.mockReset();
    driverMock.driverClose.mockResolvedValue(undefined);
    driverMock.session.mockClear();
    driverMock.driver.mockClear();
    driverMock.basic.mockClear();
  });

  it("exits 0 with a warning when the three secrets are absent", async () => {
    const warnings: string[] = [];
    const errors: string[] = [];
    const code = await runNeo4jDemoKeepalive({
      env: { NEO4J_DEMO_URI: "  ", NEO4J_DEMO_USER: "", NEO4J_DEMO_PASSWORD: "" },
      warn: (line) => warnings.push(line),
      error: (line) => errors.push(line),
    });
    expect(code).toBe(0);
    expect(warnings).toEqual([KEEPALIVE_SKIPPED]);
    expect(errors).toEqual([]);
    expect(driverMock.driver).not.toHaveBeenCalled();
  });

  it("exits 1 when only some secrets are set", async () => {
    const errors: string[] = [];
    const code = await runNeo4jDemoKeepalive({
      env: { NEO4J_DEMO_URI: `neo4j+s://${HOST}` },
      error: (line) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors).toEqual(["Set NEO4J_DEMO_USER and NEO4J_DEMO_PASSWORD."]);
    expect(driverMock.driver).not.toHaveBeenCalled();
  });

  it("runs one read on the TLS URI and logs the host and the count", async () => {
    const lines: string[] = [];
    const code = await runNeo4jDemoKeepalive({
      env: env({ NEO4J_DEMO_DATABASE: "analytics" }),
      log: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines).toEqual([`host=${HOST} database=analytics`, "nodes=12"]);
    hidden(lines.join("\n"));
    expect(driverMock.basic).toHaveBeenCalledWith("demo-user", PASSWORD);
    expect(driverMock.driver).toHaveBeenCalledTimes(1);
    const call = driverMock.driver.mock.calls[0] as unknown as [string, unknown, Record<string, unknown>];
    const [uri, , options] = call;
    expect(uri).toBe(`neo4j+s://${HOST}:7687`);
    expect(uri).not.toContain(PASSWORD);
    expect(options).toMatchObject({ userAgent: "dash-seed-keepalive", telemetryDisabled: true });
    expect(options).not.toHaveProperty("trust");
    expect(options).not.toHaveProperty("encrypted");
    expect(driverMock.session).toHaveBeenCalledWith({ database: "analytics", defaultAccessMode: "READ" });
    expect(driverMock.run).toHaveBeenCalledWith(KEEPALIVE_QUERY);
    expect(KEEPALIVE_QUERY).toBe("MATCH (n) RETURN count(n) AS n LIMIT 1");
    expect(driverMock.sessionClose).toHaveBeenCalledTimes(1);
    expect(driverMock.driverClose).toHaveBeenCalledTimes(1);
  });

  it("exits 1 and closes the driver when the read fails, without the password", async () => {
    driverMock.run.mockRejectedValueOnce(new Error(`read failed at neo4j+s://demo-user:${PASSWORD}@${HOST}/analytics`));
    const errors: string[] = [];
    const code = await runNeo4jDemoKeepalive({
      env: env(),
      error: (line) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain(PASSWORD);
    expect(errors[0]).not.toContain(`demo-user:${PASSWORD}`);
    expect(errors[0]).not.toMatch(/\/\/[^/\s]*@/);
    expect(driverMock.sessionClose).toHaveBeenCalledTimes(1);
    expect(driverMock.driverClose).toHaveBeenCalledTimes(1);
  });

  it("exits 1 for a scheme that skips certificate checks and does not open the driver", async () => {
    const errors: string[] = [];
    const code = await runNeo4jDemoKeepalive({
      env: env({ NEO4J_DEMO_URI: `bolt+ssc://demo-user:${PASSWORD}@${HOST}` }),
      error: (line) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors[0]).toMatch(/certificate checks/);
    expect(errors.join("\n")).not.toContain(PASSWORD);
    expect(driverMock.driver).not.toHaveBeenCalled();
  });

  it("exits 1 when the read returns no row", async () => {
    driverMock.run.mockResolvedValueOnce({ records: [] });
    const errors: string[] = [];
    const code = await runNeo4jDemoKeepalive({ env: env(), error: (line) => errors.push(line) });
    expect(code).toBe(1);
    expect(errors).toEqual(["Neo4j keep-alive returned no count"]);
    expect(driverMock.driverClose).toHaveBeenCalledTimes(1);
  });
});
