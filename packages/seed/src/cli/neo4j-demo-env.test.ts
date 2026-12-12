import { describe, expect, it } from "vitest";
import { demoWriterConfig, Neo4jDemoConfigError, readNeo4jDemoConfig, type DemoEnv } from "./neo4j-demo-env.ts";

const PASSWORD = "super-secret-password";

function env(overrides: DemoEnv = {}): DemoEnv {
  return {
    NEO4J_DEMO_URI: "neo4j+s://abcd.databases.neo4j.io",
    NEO4J_DEMO_USER: "demo-user",
    NEO4J_DEMO_PASSWORD: PASSWORD,
    ...overrides,
  };
}

describe("readNeo4jDemoConfig", () => {
  it("names each missing variable", () => {
    const cases: Array<{ input: DemoEnv; message: string }> = [
      { input: {}, message: "Set NEO4J_DEMO_URI, NEO4J_DEMO_USER, and NEO4J_DEMO_PASSWORD." },
      { input: { NEO4J_DEMO_URI: "  ", NEO4J_DEMO_USER: "", NEO4J_DEMO_PASSWORD: "" }, message: "Set NEO4J_DEMO_URI, NEO4J_DEMO_USER, and NEO4J_DEMO_PASSWORD." },
      { input: env({ NEO4J_DEMO_PASSWORD: "" }), message: "Set NEO4J_DEMO_PASSWORD." },
      { input: env({ NEO4J_DEMO_URI: undefined, NEO4J_DEMO_USER: undefined }), message: "Set NEO4J_DEMO_URI and NEO4J_DEMO_USER." },
    ];
    for (const item of cases) {
      expect(() => readNeo4jDemoConfig(item.input)).toThrow(Neo4jDemoConfigError);
      expect(() => readNeo4jDemoConfig(item.input)).toThrow(item.message);
    }
  });

  it("keeps neo4j+s and bolt+s, and the default database is neo4j", () => {
    const routed = readNeo4jDemoConfig(env());
    expect(routed).toMatchObject({
      connectionString: "neo4j+s://abcd.databases.neo4j.io:7687",
      host: "abcd.databases.neo4j.io",
      database: "neo4j",
      user: "demo-user",
      password: PASSWORD,
      encrypted: true,
    });
    expect(routed.connectionString).not.toContain(PASSWORD);
    expect(demoWriterConfig(routed)).toEqual({
      kind: "neo4j",
      connectionString: "neo4j+s://abcd.databases.neo4j.io:7687",
      user: "demo-user",
      password: PASSWORD,
      database: "neo4j",
    });

    const direct = readNeo4jDemoConfig(
      env({
        NEO4J_DEMO_URI: "bolt+s://db.example:7687",
        NEO4J_DEMO_DATABASE: "analytics",
      }),
    );
    expect(direct).toMatchObject({
      connectionString: "bolt+s://db.example:7687",
      host: "db.example",
      database: "analytics",
      encrypted: true,
    });
    expect(readNeo4jDemoConfig(env({ NEO4J_DEMO_DATABASE: "  " })).database).toBe("neo4j");
  });

  it("drops credentials from the driver URI and rejects a scheme that skips certificate checks", () => {
    const withUser = readNeo4jDemoConfig(
      env({
        NEO4J_DEMO_URI: `neo4j+s://neo4j:${encodeURIComponent(PASSWORD)}@abcd.databases.neo4j.io`,
        NEO4J_DEMO_USER: "ignored-user",
      }),
    );
    expect(withUser.connectionString).toBe("neo4j+s://abcd.databases.neo4j.io:7687");
    expect(withUser.host).toBe("abcd.databases.neo4j.io");
    expect(withUser.user).toBe("neo4j");
    expect(withUser.password).toBe(PASSWORD);
    expect(withUser.connectionString).not.toContain(PASSWORD);

    const insecure = `neo4j+ssc://neo4j:${PASSWORD}@abcd.databases.neo4j.io`;
    expect(() => readNeo4jDemoConfig(env({ NEO4J_DEMO_URI: insecure }))).toThrow(Neo4jDemoConfigError);
    try {
      readNeo4jDemoConfig(env({ NEO4J_DEMO_URI: insecure }));
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/certificate checks/);
      expect((error as Error).message).not.toContain(PASSWORD);
      expect((error as Error).message).not.toContain("neo4j+ssc://");
    }

    expect(() =>
      readNeo4jDemoConfig(env({ NEO4J_DEMO_URI: "bolt+s://db.example/otherdb", NEO4J_DEMO_DATABASE: "neo4j" })),
    ).toThrow(/database settings disagree/);
  });
});
