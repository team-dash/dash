import { couchbaseTarget } from "@dash/adapter-couchbase";
import { resolveNeo4jTarget } from "@dash/adapter-neo4j";
import { oracleSession } from "@dash/adapter-oracle";
import { describe, expect, it } from "vitest";
import {
  couchbaseConnectionConfig,
  mysqlConnectionConfig,
  neo4jConnectionConfig,
  oracleConnectionConfig,
  oracleHostPatch,
  oracleWalletPatch,
  type CouchbaseFormInput,
  type MysqlFormInput,
  type Neo4jFormInput,
  type OracleFormInput,
} from "./data-source-config.ts";

const WALLET_BODY = "bm90LWEtcmVhbC13YWxsZXQ=";
const WALLET_PEM = [
  "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  WALLET_BODY,
  "-----END ENCRYPTED PRIVATE KEY-----",
  "-----BEGIN CERTIFICATE-----",
  "Q0VSVElGSUNBVEVCT0RZ",
  "-----END CERTIFICATE-----",
].join("\n");

const NEO4J_URI = "neo4j+s://example.databases.neo4j.io";
const ORACLE_DESCRIPTOR =
  "(description=(address=(protocol=tcps)(host=db.example)(port=1522))(connect_data=(service_name=FREEPDB1)))";
const COUCHBASE_URI = "couchbases://cb.example.cloud.couchbase.com";

function neo4jForm(patch: Partial<Neo4jFormInput> = {}): Neo4jFormInput {
  return {
    useConnectionString: true,
    connectionString: NEO4J_URI,
    host: "localhost",
    port: "7687",
    database: "neo4j",
    user: "neo4j",
    password: "test-password",
    encryption: false,
    ...patch,
  };
}

function oracleForm(patch: Partial<OracleFormInput> = {}): OracleFormInput {
  return {
    useConnectionString: true,
    connectionString: ORACLE_DESCRIPTOR,
    host: "localhost",
    port: "1521",
    database: "",
    user: "reader",
    password: "test-password",
    ssl: true,
    walletPem: "",
    walletPassword: "",
    ...patch,
  };
}

function couchbaseForm(patch: Partial<CouchbaseFormInput> = {}): CouchbaseFormInput {
  return {
    useConnectionString: true,
    connectionString: COUCHBASE_URI,
    host: "localhost",
    port: "11210",
    bucket: "analytics",
    scope: "_default",
    user: "dash",
    password: "test-password",
    tls: false,
    ...patch,
  };
}

describe("neo4jConnectionConfig", () => {
  it("sends the user and the password with a URI that has no credentials", () => {
    const config = neo4jConnectionConfig(neo4jForm());
    expect(config).toEqual({
      kind: "neo4j",
      connectionString: NEO4J_URI,
      user: "neo4j",
      password: "test-password",
    });
    expect(resolveNeo4jTarget(config)).toMatchObject({
      uri: "neo4j+s://example.databases.neo4j.io:7687",
      user: "neo4j",
      password: "test-password",
      encrypted: true,
      database: "neo4j",
    });
    expect(resolveNeo4jTarget(config).uri).not.toContain("test-password");
  });

  it("reports a missing user for a URI with no credentials", () => {
    const config = neo4jConnectionConfig(neo4jForm({ user: "  ", password: "" }));
    expect(config).toEqual({ kind: "neo4j", connectionString: NEO4J_URI });
    expect(() => resolveNeo4jTarget(config)).toThrow("Neo4j user is required");
  });

  it("keeps credentials that are already in the URI when the fields are empty", () => {
    const config = neo4jConnectionConfig(
      neo4jForm({
        connectionString: "neo4j+s://reader:test-password@example.databases.neo4j.io",
        user: "",
        password: "",
      }),
    );
    expect(config).toEqual({
      kind: "neo4j",
      connectionString: "neo4j+s://reader:test-password@example.databases.neo4j.io",
    });
    expect(resolveNeo4jTarget(config)).toMatchObject({
      user: "reader",
      password: "test-password",
    });
  });

  it("builds host fields when URI mode is off", () => {
    expect(
      neo4jConnectionConfig(
        neo4jForm({
          useConnectionString: false,
          host: "db.example",
          port: "7687",
          database: "analytics",
          encryption: true,
        }),
      ),
    ).toEqual({
      kind: "neo4j",
      host: "db.example",
      port: 7687,
      database: "analytics",
      user: "neo4j",
      password: "test-password",
      encryption: true,
    });
  });
});

describe("oracleConnectionConfig", () => {
  it("sends the user and the password with a descriptor that has no credentials", () => {
    const config = oracleConnectionConfig(oracleForm());
    expect(config).toMatchObject({
      kind: "oracle",
      connectionString: ORACLE_DESCRIPTOR,
      user: "reader",
      password: "test-password",
      ssl: true,
    });
    expect(oracleSession(config)).toMatchObject({
      host: "db.example",
      port: 1522,
      service: "FREEPDB1",
      user: "reader",
      password: "test-password",
      ssl: true,
    });
  });

  it("reports a missing user for a descriptor with no credentials", () => {
    const config = oracleConnectionConfig(oracleForm({ user: "", password: "" }));
    expect(config).not.toHaveProperty("user");
    expect(config).not.toHaveProperty("password");
    expect(() => oracleSession(config)).toThrow(/user is required/);
  });

  it("keeps credentials that are already in an oracle URL when the fields are empty", () => {
    const config = oracleConnectionConfig(
      oracleForm({
        connectionString: "oracle://reader:test-password@db.example:1521/FREEPDB1",
        user: "",
        password: "",
        ssl: false,
      }),
    );
    expect(oracleSession(config)).toMatchObject({
      user: "reader",
      password: "test-password",
    });
  });

  it("sends the wallet with a URI and with host fields", () => {
    const uri = oracleConnectionConfig(
      oracleForm({ walletPem: `  ${WALLET_PEM}  `, walletPassword: "wallet-pass-marker", ssl: false }),
    );
    expect(uri).toMatchObject({
      kind: "oracle",
      ssl: true,
      walletPem: WALLET_PEM,
      walletPassword: "wallet-pass-marker",
    });
    expect(JSON.stringify(uri)).toContain(WALLET_BODY);

    const host = oracleConnectionConfig(
      oracleForm({
        useConnectionString: false,
        host: "db.internal",
        port: "1522",
        database: "FREEPDB1",
        walletPem: WALLET_PEM,
        walletPassword: "wallet-pass-marker",
      }),
    );
    expect(host).toEqual({
      kind: "oracle",
      host: "db.internal",
      port: 1522,
      database: "FREEPDB1",
      user: "reader",
      password: "test-password",
      ssl: true,
      walletPem: WALLET_PEM,
      walletPassword: "wallet-pass-marker",
    });
  });

  it("omits an empty wallet and an empty wallet password", () => {
    const config = oracleConnectionConfig(oracleForm());
    expect(config).not.toHaveProperty("walletPem");
    expect(config).not.toHaveProperty("walletPassword");
  });

  it("turns TLS on and selects port 1522 when the wallet is set", () => {
    expect(
      oracleWalletPatch(
        { useConnectionString: false, port: "1521" },
        WALLET_PEM,
      ),
    ).toEqual({ walletPem: WALLET_PEM, ssl: true, port: "1522" });
    expect(
      oracleWalletPatch({ useConnectionString: true, port: "1521" }, WALLET_PEM),
    ).toEqual({ walletPem: WALLET_PEM, ssl: true });
    expect(oracleWalletPatch({ useConnectionString: true, port: "1521" }, "  ")).toEqual({
      walletPem: "  ",
    });
    expect(
      oracleHostPatch(
        { port: "1522", ssl: true, walletPem: WALLET_PEM },
        "db.internal",
      ),
    ).toEqual({ host: "db.internal", port: "1522", ssl: true });
    expect(
      oracleHostPatch({ port: "1522", ssl: true, walletPem: "" }, "db.internal"),
    ).toEqual({ host: "db.internal", port: "1521", ssl: true });
  });
});

describe("couchbaseConnectionConfig", () => {
  it("sends the user, the password, and the bucket with a host URI", () => {
    const config = couchbaseConnectionConfig(couchbaseForm());
    expect(config).toEqual({
      kind: "couchbase",
      connectionString: COUCHBASE_URI,
      user: "dash",
      password: "test-password",
      bucket: "analytics",
    });
    const target = couchbaseTarget(config);
    expect(target).toMatchObject({
      user: "dash",
      password: "test-password",
      bucket: "analytics",
      tls: true,
    });
    expect(target.connectionString).not.toContain("test-password");
  });

  it("reports a missing user for a host URI with no credentials", () => {
    const config = couchbaseConnectionConfig(couchbaseForm({ user: "", password: "" }));
    expect(config).not.toHaveProperty("user");
    expect(() => couchbaseTarget(config)).toThrow(/user is required/);
  });

  it("keeps credentials that are already in the URI when the fields are empty", () => {
    const config = couchbaseConnectionConfig(
      couchbaseForm({
        connectionString: "couchbases://dash:test-password@cb.example.cloud.couchbase.com/analytics",
        user: "",
        password: "",
        bucket: "",
      }),
    );
    expect(couchbaseTarget(config)).toMatchObject({
      user: "dash",
      password: "test-password",
      bucket: "analytics",
    });
  });
});

function mysqlForm(patch: Partial<MysqlFormInput> = {}): MysqlFormInput {
  return {
    useConnectionString: false,
    connectionString: "mysql://reader:test-password@db.example:3306/analytics",
    host: "db.example",
    port: "3306",
    database: "analytics",
    user: "reader",
    password: "test-password",
    ssl: true,
    mysqlSslCa: "",
    sslAcceptSelfSigned: false,
    ...patch,
  };
}

describe("mysqlConnectionConfig", () => {
  const ca = "-----BEGIN CERTIFICATE-----\nTVlTUUxDQU1BUktFUg==\n-----END CERTIFICATE-----";

  it("sends the CA and the self-signed flag with host fields", () => {
    expect(
      mysqlConnectionConfig(
        mysqlForm({
          mysqlSslCa: `  ${ca}  `,
          sslAcceptSelfSigned: true,
        }),
      ),
    ).toEqual({
      kind: "mysql",
      host: "db.example",
      port: 3306,
      database: "analytics",
      user: "reader",
      password: "test-password",
      ssl: true,
      sslCa: ca,
      sslAcceptSelfSigned: true,
    });
  });

  it("sends the CA and the self-signed flag with a URI", () => {
    expect(
      mysqlConnectionConfig(
        mysqlForm({
          useConnectionString: true,
          mysqlSslCa: ca,
          sslAcceptSelfSigned: false,
        }),
      ),
    ).toEqual({
      kind: "mysql",
      connectionString: "mysql://reader:test-password@db.example:3306/analytics",
      ssl: true,
      sslCa: ca,
      sslAcceptSelfSigned: false,
    });
  });

  it("omits the CA and the flag when SSL is off", () => {
    const config = mysqlConnectionConfig(
      mysqlForm({
        ssl: false,
        mysqlSslCa: ca,
        sslAcceptSelfSigned: true,
      }),
    );
    expect(config).toEqual({
      kind: "mysql",
      host: "db.example",
      port: 3306,
      database: "analytics",
      user: "reader",
      password: "test-password",
      ssl: false,
    });
    expect(config).not.toHaveProperty("sslCa");
    expect(config).not.toHaveProperty("sslAcceptSelfSigned");
  });

  it("omits an empty CA when SSL is on", () => {
    const config = mysqlConnectionConfig(mysqlForm({ mysqlSslCa: "  " }));
    expect(config).not.toHaveProperty("sslCa");
    expect(config).toMatchObject({ ssl: true, sslAcceptSelfSigned: false });
  });
});
