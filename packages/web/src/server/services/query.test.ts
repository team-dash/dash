import { describe, expect, it } from "vitest";
import { testConnectionConfig } from "./query.ts";

describe("testConnectionConfig", () => {
  it("reports an invalid BigQuery project as a failed connection test", async () => {
    const result = await testConnectionConfig({
      kind: "bigquery",
      projectId: "not a project",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/project/i);
  });

  it("reports an invalid Databricks SQL host as a failed connection test", async () => {
    const result = await testConnectionConfig({
      kind: "databricks",
      host: "not a host",
      httpPath: "/sql/1.0/warehouses/dash",
      token: "dash",
      catalog: "dash",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
  });

  it("reports an invalid Oracle connection string without the password", async () => {
    const result = await testConnectionConfig({
      kind: "oracle",
      connectionString: "postgres://reader:super-secret@localhost/dash",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/oracle:\/\//);
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid MySQL CA without the certificate text", async () => {
    const marker = "MYSQLCAMARKER";
    const result = await testConnectionConfig({
      kind: "mysql",
      host: "db.example",
      database: "analytics",
      user: "reader",
      password: "super-secret",
      ssl: true,
      sslCa: `not a certificate ${marker}`,
    });
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Invalid MySQL CA certificate");
    expect(result.message).not.toContain(marker);
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid Oracle wallet without the wallet text", async () => {
    const marker = "bm90LWEtcmVhbC13YWxsZXQ=";
    const result = await testConnectionConfig({
      kind: "oracle",
      host: "db.internal",
      database: "FREEPDB1",
      user: "reader",
      password: "super-secret",
      walletPem: `not a wallet ${marker}`,
      walletPassword: "wallet-pass-marker",
    });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Invalid Oracle wallet/);
    expect(result.message).not.toContain(marker);
    expect(result.message).not.toContain("wallet-pass-marker");
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid Db2 host without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "db2",
      host: "not a host",
      database: "DASH",
      user: "db2inst1",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid SAP HANA host without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "hana",
      host: "not a host",
      user: "dash",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid MariaDB connection URI as a failed connection test", async () => {
    const result = await testConnectionConfig({
      kind: "mariadb",
      connectionString: "mysql://localhost/dash",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/mariadb:\/\//);
  });

  it("rejects a SAP HANA URI that tries to set a driver option", async () => {
    const result = await testConnectionConfig({
      kind: "hana",
      connectionString: "hana://dash:super-secret@hana.internal/HXE?traceFile=/tmp/hana.log",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported sap hana connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toContain("traceFile");
  });

  it("reports an invalid MySQL connection URI as a failed connection test", async () => {
    const result = await testConnectionConfig({
      kind: "mysql",
      connectionString: "postgres://localhost/dash",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/mysql:\/\//);
  });

  it("reports an invalid DocumentDB host without the password", async () => {
    const result = await testConnectionConfig({
      kind: "documentdb",
      host: "bad host",
      database: "dash",
      user: "dash",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toContain("bad host");
  });

  it("reports an invalid MongoDB host as a failed connection test", async () => {
    const result = await testConnectionConfig({
      kind: "mongodb",
      host: "bad host",
      database: "dash",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
  });

  it("reports an invalid Redshift host without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "redshift",
      host: "not a host",
      database: "dash",
      user: "dash",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
    expect(result.message).not.toContain("super-secret");
  });

  it("rejects a Redshift URI that tries to set driver options", async () => {
    const result = await testConnectionConfig({
      kind: "redshift",
      connectionString:
        "redshift://dash:super-secret@example.redshift.amazonaws.com/analytics?options=-c",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported redshift connection parameter/i);
    expect(result.message).not.toMatch(/options/i);
    expect(result.message).not.toContain("super-secret");
  });

  it("rejects an OpenSearch URI that sets an unknown parameter without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "opensearch",
      connectionString: "https://dash:super-secret@search.example.com?debug=1",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported opensearch connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/debug/i);
  });

  it("rejects a CockroachDB URI that sets driver options without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "cockroachdb",
      connectionString: "cockroachdb://dash:super-secret@db.example.com/analytics?options=-c",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported cockroachdb connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/options/i);
  });

  it("reports an invalid CockroachDB host without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "cockroachdb",
      host: "not a host",
      database: "dash",
      user: "dash",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
    expect(result.message).not.toContain("super-secret");
  });

  it("reports an invalid Couchbase host without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "couchbase",
      host: "not a host",
      bucket: "dash",
      user: "dash",
      password: "super-secret",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/host/i);
    expect(result.message).not.toContain("not a host");
    expect(result.message).not.toContain("super-secret");
  });

  it("rejects a Couchbase URI that sets a driver option", async () => {
    const result = await testConnectionConfig({
      kind: "couchbase",
      connectionString: "couchbase://dash:super-secret@127.0.0.1:11210/dash?tls_verify=none",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported couchbase connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/tls_verify/i);
  });

  it("rejects a Stripe URI that names another host without echoing the key", async () => {
    const result = await testConnectionConfig({
      kind: "stripe",
      connectionString: "stripe://sk_test_supersecret@evil.example?debug=1",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported stripe connection parameter/i);
    expect(result.message).not.toContain("sk_test_supersecret");
    expect(result.message).not.toMatch(/debug/i);
    expect(result.message).not.toContain("evil.example");
  });

  it("rejects a Neo4j URI that sets a driver option without echoing the password", async () => {
    const result = await testConnectionConfig({
      kind: "neo4j",
      connectionString: "bolt://dash:super-secret@127.0.0.1:7687?trust=all",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported neo4j connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/trust/i);
  });

  it("rejects a Cassandra URI that tries to set driver options", async () => {
    const result = await testConnectionConfig({
      kind: "cassandra",
      connectionString: "cassandra://dash:super-secret@db.example/analytics?options=1",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported cassandra connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/options/i);
  });

  it("rejects a DynamoDB URI that sets an unknown parameter", async () => {
    const result = await testConnectionConfig({
      kind: "dynamodb",
      connectionString: "dynamodb://AKIAIOSFODNN7EXAMPLE:super-secret@us-east-1?debug=1",
    });
    expect(result.ok).toBe(false);
    expect(result.latencyMs).toBe(0);
    expect(result.message).toMatch(/unsupported dynamodb connection parameter/i);
    expect(result.message).not.toContain("super-secret");
    expect(result.message).not.toMatch(/debug/i);
  });
});
