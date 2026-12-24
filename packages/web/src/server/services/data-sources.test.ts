import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser } from "../auth.ts";
import { dataSources } from "../db.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import {
  createDataSource,
  deleteDataSource,
  getDataSource,
  getDataSourceConfig,
  listDataSources,
} from "./data-sources.ts";

describe("data source records", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("adds and removes a data source", async () => {
    const admin = await createUser({
      email: "admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Finance warehouse",
      description: "Quarterly metrics",
      config: { kind: "postgres", host: "127.0.0.1", database: "finance", user: "analyst" },
      createdBy: admin.id,
    });
    expect(created.name).toBe("Finance warehouse");
    const access = { workspaceId: `personal:${admin.id}`, includeUnowned: false };
    expect((await listDataSources(access)).map((source) => source.id)).toContain(created.id);
    expect(await deleteDataSource(access, created.id)).toBe(true);
    expect(await listDataSources(access)).toEqual([]);
    expect(await deleteDataSource(access, created.id)).toBe(false);
  });

  it("reads a stored source that also has a workspace id", async () => {
    const admin = await createUser({
      email: "workspace-id-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Finance warehouse",
      description: "Quarterly metrics",
      config: { kind: "postgres", host: "127.0.0.1", database: "finance", user: "analyst" },
      createdBy: admin.id,
    });
    await (await dataSources()).updateOne(
      { _id: created.id },
      { $set: { workspaceId: "team-finance" } },
    );
    const owner = { workspaceId: "team-finance", includeUnowned: false };
    const other = { workspaceId: `personal:${admin.id}`, includeUnowned: false };
    const listed = (await listDataSources(owner)).find((source) => source.id === created.id);
    const loaded = await getDataSource(owner, created.id);
    expect(listed).toMatchObject({
      id: created.id,
      name: "Finance warehouse",
      createdBy: admin.id,
    });
    expect(loaded).toMatchObject({
      id: created.id,
      name: "Finance warehouse",
      createdBy: admin.id,
    });
    expect(listed).not.toHaveProperty("workspaceId");
    expect(loaded).not.toHaveProperty("workspaceId");
    expect(await getDataSourceConfig(owner, created.id)).toMatchObject({
      kind: "postgres",
      host: "127.0.0.1",
      database: "finance",
      user: "analyst",
    });
    expect((await listDataSources(other)).map((source) => source.id)).not.toContain(created.id);
    expect(await getDataSource(other, created.id)).toBeUndefined();
  });

  it("summarizes a Snowflake source without exposing the password", async () => {
    const admin = await createUser({
      email: "snowflake-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Snowflake analytics",
      description: "Warehouse",
      config: {
        kind: "snowflake",
        account: "xy12345.us-east-1",
        user: "analyst",
        warehouse: "COMPUTE_WH",
        database: "ANALYTICS",
        schema: "PUBLIC",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("snowflake");
    expect(created.summary).toEqual({
      account: "xy12345.us-east-1",
      warehouse: "COMPUTE_WH",
      database: "ANALYTICS",
      schema: "PUBLIC",
      role: "",
    });
    expect(created.summary).not.toHaveProperty("password");
  });

  it("summarizes a MySQL source without the password", async () => {
    const admin = await createUser({
      email: "mysql-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "MySQL analytics",
      description: "Warehouse",
      config: {
        kind: "mysql",
        host: "mysql.internal",
        port: 3306,
        database: "analytics",
        user: "reader",
        password: "super-secret",
        ssl: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("mysql");
    expect(created.summary).toEqual({
      host: "mysql.internal",
      port: 3306,
      database: "analytics",
      user: "reader",
      ssl: true,
      customCa: false,
      acceptSelfSigned: false,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const fromUri = await createDataSource({
      name: "MySQL URI",
      description: "URI",
      config: {
        kind: "mysql",
        connectionString: "mysql://reader:super-secret@mysql.internal:3306/analytics",
      },
      createdBy: admin.id,
    });
    expect(fromUri.summary).toEqual({
      host: "mysql.internal",
      port: 3306,
      database: "analytics",
      user: "reader",
      ssl: false,
      customCa: false,
      acceptSelfSigned: false,
    });
    expect(JSON.stringify(fromUri.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "MySQL malformed",
      description: "Malformed URI",
      config: {
        kind: "mysql",
        connectionString: "mysql://reader:super/secret@mysql.internal/analytics",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "(connection string)",
      database: "",
      user: "",
      ssl: false,
      customCa: false,
      acceptSelfSigned: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("secret");
  });

  it("stores a MySQL CA and omits it from the summary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dash-mysql-ca-"));
    const certPath = join(dir, "ca.pem");
    let sslCa = "";
    try {
      execFileSync(
        "openssl",
        [
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-keyout",
          join(dir, "ca.key"),
          "-out",
          certPath,
          "-days",
          "1",
          "-nodes",
          "-subj",
          "/CN=dash-mysql-test",
        ],
        { stdio: "ignore" },
      );
      sslCa = readFileSync(certPath, "utf8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const marker = sslCa.split("\n").find((line) => /^[A-Za-z0-9+/=]{40,}$/.test(line));
    expect(marker).toBeTruthy();
    const admin = await createUser({
      email: "mysql-ca-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "MySQL CA",
      description: "Private CA",
      config: {
        kind: "mysql",
        host: "db.example",
        port: 3306,
        database: "analytics",
        user: "reader",
        password: "super-secret",
        ssl: true,
        sslCa,
        sslAcceptSelfSigned: true,
      },
      createdBy: admin.id,
    });
    expect(created.summary).toMatchObject({
      host: "db.example",
      ssl: true,
      customCa: true,
      acceptSelfSigned: true,
    });
    const access = { workspaceId: `personal:${admin.id}`, includeUnowned: false };
    const listed = JSON.stringify(await listDataSources(access));
    expect(listed).not.toContain(marker);
    expect(listed).not.toContain("BEGIN CERTIFICATE");
    expect(listed).not.toContain("super-secret");
    const stored = await getDataSourceConfig(access, created.id);
    expect(stored).toMatchObject({ sslCa, sslAcceptSelfSigned: true, password: "super-secret" });
  });

  it("summarizes a Db2 source without the password", async () => {
    const admin = await createUser({
      email: "db2-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Db2 warehouse",
      description: "Orders",
      config: {
        kind: "db2",
        host: "db2.internal",
        database: "dash",
        user: "db2inst1",
        password: "super-secret",
        schema: "ANALYTICS",
        ssl: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("db2");
    expect(created.summary).toEqual({
      host: "db2.internal",
      port: 50000,
      database: "DASH",
      user: "db2inst1",
      schema: "ANALYTICS",
      ssl: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Db2 malformed",
      description: "Bad URI",
      config: {
        kind: "db2",
        connectionString: "db2://db2inst1:super-secret@db2.internal/DASH?debug=1",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "",
      port: "",
      database: "",
      user: "",
      schema: "",
      ssl: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a MariaDB source without the password", async () => {
    const admin = await createUser({
      email: "mariadb-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "MariaDB analytics",
      description: "Warehouse",
      config: {
        kind: "mariadb",
        host: "db.internal",
        port: 3306,
        database: "analytics",
        user: "reader",
        password: "super-secret",
        ssl: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("mariadb");
    expect(created.summary).toEqual({
      host: "db.internal",
      port: 3306,
      database: "analytics",
      user: "reader",
      ssl: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const fromUri = await createDataSource({
      name: "MariaDB URI",
      description: "URI",
      config: {
        kind: "mariadb",
        connectionString: "mariadb://reader:super-secret@db.internal:3306/analytics",
      },
      createdBy: admin.id,
    });
    expect(fromUri.summary).toEqual({
      host: "db.internal",
      port: 3306,
      database: "analytics",
      user: "reader",
      ssl: false,
    });
    expect(JSON.stringify(fromUri.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "MariaDB malformed",
      description: "Malformed URI",
      config: {
        kind: "mariadb",
        connectionString: "mariadb://reader:super/secret@db.internal/analytics",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "(connection string)",
      database: "",
      user: "",
      ssl: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("secret");
  });

  it("summarizes a MongoDB source without the password", async () => {
    const admin = await createUser({
      email: "mongo-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Events",
      description: "App events",
      config: {
        kind: "mongodb",
        host: "mongo.internal",
        port: 27017,
        database: "events",
        user: "reader",
        password: "super-secret",
        authSource: "admin",
        tls: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("mongodb");
    expect(created.summary).toEqual({
      host: "mongo.internal",
      port: 27017,
      database: "events",
      user: "reader",
      tls: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const fromUri = await createDataSource({
      name: "Events URI",
      description: "URI",
      config: {
        kind: "mongodb",
        connectionString: "mongodb://reader:super-secret@mongo.internal:27017/events?authSource=admin",
        tls: true,
      },
      createdBy: admin.id,
    });
    expect(fromUri.summary).toEqual({
      host: "(connection string)",
      database: "events",
      user: "",
      tls: true,
    });
    expect(JSON.stringify(fromUri.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Events malformed",
      description: "Malformed URI",
      config: {
        kind: "mongodb",
        connectionString: "mongodb://reader:super/secret@mongo.internal/events",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary.database).toBe("");
    expect(JSON.stringify(malformed.summary)).not.toContain("secret");

    const srv = await createDataSource({
      name: "Events SRV",
      description: "SRV",
      config: {
        kind: "mongodb",
        connectionString: "mongodb+srv://reader:super-secret@cluster.example.net/events",
      },
      createdBy: admin.id,
    });
    expect(srv.summary).toMatchObject({
      database: "events",
      tls: true,
    });
    expect(JSON.stringify(srv.summary)).not.toContain("super-secret");

    const replica = await createDataSource({
      name: "Events replica",
      description: "Replica set",
      config: {
        kind: "mongodb",
        connectionString: "mongodb://reader:super-secret@h1:27017,h2:27017/analytics?replicaSet=rs0",
        database: "analytics",
      },
      createdBy: admin.id,
    });
    expect(replica.summary.database).toBe("analytics");
    expect(replica.summary.tls).toBe(false);
    expect(JSON.stringify(replica.summary)).not.toContain("super-secret");
  });

  it("summarizes a DocumentDB source without the password or the CA bundle", async () => {
    const admin = await createUser({
      email: "docdb-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Orders",
      description: "DocumentDB",
      config: {
        kind: "documentdb",
        host: "cluster.us-east-1.docdb.amazonaws.com",
        port: 27017,
        database: "orders",
        user: "reader",
        password: "super-secret",
        authSource: "admin",
        replicaSet: "rs0",
        readPreference: "secondaryPreferred",
        caBundle: "-----BEGIN CERTIFICATE-----\nTESTCERT\n-----END CERTIFICATE-----\n",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("documentdb");
    expect(created.summary).toEqual({
      host: "cluster.us-east-1.docdb.amazonaws.com",
      port: 27017,
      database: "orders",
      user: "reader",
      tls: true,
      replicaSet: "rs0",
      readPreference: "secondaryPreferred",
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");
    expect(JSON.stringify(created.summary)).not.toContain("TESTCERT");
  });

  it("summarizes a BigQuery source without the service account key", async () => {
    const admin = await createUser({
      email: "bq-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Warehouse",
      description: "BigQuery",
      config: {
        kind: "bigquery",
        projectId: "dash-prod",
        dataset: "analytics",
        location: "US",
        credentials: {
          client_email: "dash@example.iam.gserviceaccount.com",
          private_key: "-----BEGIN PRIVATE KEY-----\nsecret-key-material\n-----END PRIVATE KEY-----\n",
        },
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("bigquery");
    expect(created.summary).toEqual({
      project: "dash-prod",
      dataset: "analytics",
      location: "US",
      endpoint: "bigquery.googleapis.com",
      auth: "service-account",
    });
    expect(JSON.stringify(created.summary)).not.toContain("secret-key-material");
    expect(JSON.stringify(created.summary)).not.toContain("PRIVATE KEY");

    const emulator = await createDataSource({
      name: "Local BigQuery",
      description: "Emulator",
      config: {
        kind: "bigquery",
        projectId: "dash",
        dataset: "analytics",
        apiEndpoint: "http://127.0.0.1:9059",
      },
      createdBy: admin.id,
    });
    expect(emulator.summary).toEqual({
      project: "dash",
      dataset: "analytics",
      location: "",
      endpoint: "127.0.0.1:9059",
      auth: "anonymous",
    });

    const google = await createDataSource({
      name: "Google BigQuery",
      description: "ADC",
      config: {
        kind: "bigquery",
        projectId: "dash-prod",
        apiEndpoint: "https://bigquery.googleapis.com",
      },
      createdBy: admin.id,
    });
    expect(google.summary.auth).toBe("adc");
    expect(google.summary.endpoint).toBe("bigquery.googleapis.com");
  });

  it("summarizes a Redshift source without the password", async () => {
    const admin = await createUser({
      email: "redshift-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Warehouse",
      description: "Redshift",
      config: {
        kind: "redshift",
        connectionString:
          "redshift://reader:super-secret@example.redshift.amazonaws.com:5439/analytics?sslmode=require",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("redshift");
    expect(created.summary).toEqual({
      host: "example.redshift.amazonaws.com",
      port: 5439,
      database: "analytics",
      user: "reader",
      ssl: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const rejected = await createDataSource({
      name: "Broken",
      description: "Redshift",
      config: {
        kind: "redshift",
        connectionString: "redshift://reader:super-secret@example.redshift.amazonaws.com/analytics?options=-c",
      },
      createdBy: admin.id,
    });
    expect(JSON.stringify(rejected.summary)).not.toContain("super-secret");
    expect(rejected.summary.password).toBeUndefined();
  });

  it("summarizes a CockroachDB source without the password or the CA", async () => {
    const admin = await createUser({
      email: "cockroach-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Ledger",
      description: "CockroachDB",
      config: {
        kind: "cockroachdb",
        connectionString:
          "cockroachdb://reader:super-secret@db.example.com:26257/analytics?sslmode=verify-full&options=--cluster%3Dapp-cluster",
        sslCa: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("cockroachdb");
    expect(created.summary).toEqual({
      host: "db.example.com",
      port: 26257,
      database: "analytics",
      user: "reader",
      ssl: true,
      cluster: "app-cluster",
      customCa: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");
    expect(JSON.stringify(created.summary)).not.toContain("BEGIN CERTIFICATE");

    const rejected = await createDataSource({
      name: "Broken ledger",
      description: "CockroachDB",
      config: {
        kind: "cockroachdb",
        connectionString: "cockroachdb://reader:super-secret@db.example.com/analytics?options=-c",
      },
      createdBy: admin.id,
    });
    expect(JSON.stringify(rejected.summary)).not.toContain("super-secret");
    expect(rejected.summary.password).toBeUndefined();
    expect(rejected.summary.sslCa).toBeUndefined();
  });

  it("summarizes an Oracle source without the password", async () => {
    const admin = await createUser({
      email: "oracle-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Autonomous DB",
      description: "Warehouse",
      config: {
        kind: "oracle",
        host: "db.adb.us-ashburn-1.oraclecloud.com",
        database: "db_high.adb.oraclecloud.com",
        user: "reader",
        password: "super-secret",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("oracle");
    expect(created.summary).toEqual({
      host: "db.adb.us-ashburn-1.oraclecloud.com",
      port: 1522,
      database: "db_high.adb.oraclecloud.com",
      user: "reader",
      ssl: true,
      cloud: true,
      wallet: false,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken Oracle",
      description: "Bad URI",
      config: {
        kind: "oracle",
        connectionString: "postgres://reader:super-secret@localhost/dash",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "(connection string)",
      database: "",
      user: "",
      ssl: false,
      cloud: false,
      wallet: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("stores an Oracle wallet and omits it from the summary", async () => {
    const walletPem = [
      "-----BEGIN ENCRYPTED PRIVATE KEY-----",
      "bm90LWEtcmVhbC13YWxsZXQ=",
      "-----END ENCRYPTED PRIVATE KEY-----",
      "-----BEGIN CERTIFICATE-----",
      "Q0VSVElGSUNBVEVCT0RZ",
      "-----END CERTIFICATE-----",
    ].join("\n");
    const admin = await createUser({
      email: "oracle-wallet-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Autonomous DB wallet",
      description: "mTLS",
      config: {
        kind: "oracle",
        host: "db.adb.us-ashburn-1.oraclecloud.com",
        database: "db_high.adb.oraclecloud.com",
        user: "reader",
        password: "super-secret",
        walletPem,
        walletPassword: "wallet-pass-marker",
      },
      createdBy: admin.id,
    });
    expect(created.summary).toMatchObject({ wallet: true, ssl: true, port: 1522 });
    const access = { workspaceId: `personal:${admin.id}`, includeUnowned: false };
    const listed = JSON.stringify(await listDataSources(access));
    expect(listed).not.toContain("bm90LWEtcmVhbC13YWxsZXQ=");
    expect(listed).not.toContain("wallet-pass-marker");
    expect(listed).not.toContain("super-secret");
    expect(listed).not.toContain("BEGIN CERTIFICATE");
    expect(listed).not.toContain("PRIVATE KEY");
    const stored = await getDataSourceConfig(access, created.id);
    expect(stored).toMatchObject({ walletPem, walletPassword: "wallet-pass-marker" });
  });

  it("summarizes a Databricks SQL source without the token", async () => {
    const admin = await createUser({
      email: "databricks-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Lakehouse",
      description: "Databricks SQL",
      config: {
        kind: "databricks",
        host: "adb-1.12.azuredatabricks.net",
        httpPath: "/sql/1.0/warehouses/abc",
        token: "dapi-secret-value",
        catalog: "main",
        schema: "analytics",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("databricks");
    expect(created.summary).toEqual({
      host: "adb-1.12.azuredatabricks.net",
      warehouse: "abc",
      catalog: "main",
      schema: "analytics",
      endpoint: "adb-1.12.azuredatabricks.net",
    });
    expect(JSON.stringify(created.summary)).not.toContain("dapi-secret-value");

    const malformed = await createDataSource({
      name: "Broken warehouse",
      description: "Bad URI",
      config: {
        kind: "databricks",
        connectionString: "databricks://token:super-secret@/not-a-path",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "",
      warehouse: "",
      catalog: "",
      schema: "",
      endpoint: "",
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a SAP HANA source without the password", async () => {
    const admin = await createUser({
      email: "hana-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "HANA analytics",
      description: "Warehouse",
      config: {
        kind: "hana",
        host: "hana.internal",
        port: 30015,
        database: "HXE",
        schema: "ANALYTICS",
        user: "reader",
        password: "super-secret",
        encrypt: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("hana");
    expect(created.summary).toEqual({
      host: "hana.internal",
      port: 30015,
      database: "HXE",
      schema: "ANALYTICS",
      user: "reader",
      encrypt: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken HANA",
      description: "Bad URI",
      config: {
        kind: "hana",
        connectionString: "hana://reader:super-secret@hana.internal/HXE?traceFile=/tmp/x",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "",
      port: "",
      database: "",
      schema: "",
      user: "",
      encrypt: true,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a Stripe source without the secret key", async () => {
    const admin = await createUser({
      email: "stripe-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Billing",
      description: "Stripe",
      config: {
        kind: "stripe",
        apiKey: "sk_test_supersecret",
        apiEndpoint: "https://api.stripe.com",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("stripe");
    expect(created.summary).toEqual({
      endpoint: "api.stripe.com",
      mode: "test",
      restricted: false,
    });
    expect(JSON.stringify(created.summary)).not.toContain("sk_test_supersecret");

    const malformed = await createDataSource({
      name: "Broken billing",
      description: "Bad URI",
      config: {
        kind: "stripe",
        connectionString: "stripe://sk_test_supersecret@evil.example?debug=1",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({ endpoint: "", mode: "", restricted: false });
    expect(JSON.stringify(malformed.summary)).not.toContain("sk_test_supersecret");
  });

  it("summarizes an OpenSearch source without the password or the secret key", async () => {
    const admin = await createUser({
      email: "opensearch-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Search",
      description: "OpenSearch",
      config: {
        kind: "opensearch",
        node: "https://search-domain.us-east-1.es.amazonaws.com",
        region: "us-east-1",
        accessKeyId: "AKIDEXAMPLE",
        secretAccessKey: "super-secret",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("opensearch");
    expect(created.summary).toEqual({
      node: "search-domain.us-east-1.es.amazonaws.com",
      auth: "sigv4",
      region: "us-east-1",
      service: "es",
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken search",
      description: "Bad URI",
      config: {
        kind: "opensearch",
        connectionString: "https://dash:super-secret@evil.example?debug=1",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({ node: "", auth: "", region: "", service: "" });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a Couchbase source without the password", async () => {
    const admin = await createUser({
      email: "couchbase-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Documents",
      description: "Couchbase",
      config: {
        kind: "couchbase",
        host: "cb.example.com",
        port: 11210,
        user: "reader",
        password: "super-secret",
        bucket: "analytics",
        scope: "app",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("couchbase");
    expect(created.summary).toEqual({
      host: "cb.example.com",
      port: 11210,
      bucket: "analytics",
      scope: "app",
      user: "reader",
      tls: false,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken documents",
      description: "Bad URI",
      config: {
        kind: "couchbase",
        connectionString: "couchbase://reader:super-secret@127.0.0.1/analytics?tls_verify=none",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "",
      port: 0,
      bucket: "",
      scope: "",
      user: "",
      tls: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a Neo4j source without the password", async () => {
    const admin = await createUser({
      email: "neo4j-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Graph",
      description: "Neo4j",
      config: {
        kind: "neo4j",
        host: "db.example",
        port: 7687,
        database: "analytics",
        user: "reader",
        password: "super-secret",
        encryption: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("neo4j");
    expect(created.summary).toEqual({
      host: "db.example",
      port: 7687,
      database: "analytics",
      user: "reader",
      encryption: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken graph",
      description: "Bad URI",
      config: {
        kind: "neo4j",
        connectionString: "bolt://dash:super-secret@db.example?trust=all",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "",
      port: "",
      database: "",
      user: "",
      encryption: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a Cassandra source without the password", async () => {
    const admin = await createUser({
      email: "cassandra-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Cassandra analytics",
      description: "Events",
      config: {
        kind: "cassandra",
        host: "db.example",
        port: 9042,
        keyspace: "analytics",
        localDataCenter: "dc1",
        user: "reader",
        password: "super-secret",
        ssl: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("cassandra");
    expect(created.summary).toEqual({
      host: "db.example",
      port: 9042,
      keyspace: "analytics",
      localDataCenter: "dc1",
      user: "reader",
      ssl: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken Cassandra",
      description: "Bad URI",
      config: {
        kind: "cassandra",
        connectionString: "cassandra://reader:super-secret@db.example/analytics?options=1",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({
      host: "(connection string)",
      port: "",
      keyspace: "",
      localDataCenter: "",
      user: "",
      ssl: false,
    });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

  it("summarizes a ClickHouse source without the password", async () => {
    const admin = await createUser({
      email: "clickhouse-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Analytics",
      description: "ClickHouse",
      config: {
        kind: "clickhouse",
        connectionString: "https://reader:super-secret@abc.clickhouse.cloud:8443/analytics",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("clickhouse");
    expect(created.summary).toEqual({
      host: "abc.clickhouse.cloud",
      port: 8443,
      database: "analytics",
      user: "reader",
      ssl: true,
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const rejected = await createDataSource({
      name: "Unsafe ClickHouse",
      description: "Rejected setting",
      config: {
        kind: "clickhouse",
        connectionString: "clickhouse://reader:super-secret@abc.clickhouse.cloud/analytics?readonly=0",
      },
      createdBy: admin.id,
    });
    expect(rejected.summary).toEqual({
      host: "",
      port: "",
      database: "",
      user: "",
      ssl: false,
    });
    expect(JSON.stringify(rejected.summary)).not.toContain("super-secret");
  });

  it("summarizes a DynamoDB source without the secret key", async () => {
    const admin = await createUser({
      email: "dynamodb-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Orders",
      description: "DynamoDB",
      config: {
        kind: "dynamodb",
        region: "us-east-1",
        accessKeyId: "dash",
        secretAccessKey: "dashsecret",
        endpoint: "http://127.0.0.1:8009",
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("dynamodb");
    expect(created.summary).toEqual({
      region: "us-east-1",
      endpoint: "127.0.0.1:8009",
      accessKeyId: "dash",
    });
    expect(JSON.stringify(created.summary)).not.toContain("dashsecret");

    const malformed = await createDataSource({
      name: "Broken orders",
      description: "Bad URI",
      config: {
        kind: "dynamodb",
        connectionString: "dynamodb://not a uri",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({ region: "", endpoint: "", accessKeyId: "" });
  });

  it("summarizes an Elasticsearch source without the password", async () => {
    const admin = await createUser({
      email: "elasticsearch-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const created = await createDataSource({
      name: "Search",
      description: "Elasticsearch",
      config: {
        kind: "elasticsearch",
        host: "search.example",
        port: 9200,
        user: "reader",
        password: "super-secret",
        tls: true,
      },
      createdBy: admin.id,
    });
    expect(created.kind).toBe("elasticsearch");
    expect(created.summary).toEqual({
      host: "search.example",
      port: 9200,
      user: "reader",
      tls: true,
      auth: "basic",
    });
    expect(JSON.stringify(created.summary)).not.toContain("super-secret");

    const malformed = await createDataSource({
      name: "Broken search",
      description: "Bad URI",
      config: {
        kind: "elasticsearch",
        connectionString: "http://reader:super-secret@search.example:9200",
      },
      createdBy: admin.id,
    });
    expect(malformed.summary).toEqual({ host: "", port: 0, user: "", tls: false, auth: "" });
    expect(JSON.stringify(malformed.summary)).not.toContain("super-secret");
  });

});
