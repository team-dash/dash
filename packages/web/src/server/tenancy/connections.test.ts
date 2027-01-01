import type { ConnectionConfig } from "@dash/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assertConnectionAllowed } from "./connections.ts";
import { installEgressGuard } from "./egress.ts";

beforeAll(() => {
  vi.stubEnv("DASH_SECRET", "unit-test-secret");
  vi.stubEnv("MONGODB_URI", "mongodb://127.0.0.1/dash");
  installEgressGuard();
});
afterAll(() => vi.unstubAllEnvs());

describe("the connection rules for an organization", () => {
  const mongo = (options: string) => ({ kind: "mongodb", connectionString: `mongodb://u:p@db.example.com/sales?${options}` });
  const postgres = (options: string) => ({ kind: "postgres", connectionString: `postgres://u:p@db.example.com/sales?${options}` });
  const search = { kind: "opensearch", node: "https://search.example.com", region: "us-east-1" };

  it.each([
    ["the native Db2 driver", /Db2 is not available/, { kind: "db2" }],
    ["the native SAP HANA driver", /SAP HANA is not available/, { kind: "hana" }],
    ["the native Couchbase driver", /Couchbase is not available/, { kind: "couchbase" }],
    ["a token file of the server", /authentication is not/, mongo("authMechanism=MONGODB-OIDC")],
    ["AWS credentials of the server", /authentication is not/, mongo("AUTHMECHANISM=MONGODB-AWS")],
    ["a MongoDB certificate file", /tlscertificatekeyfile is not/, mongo("tls=true&tlsCertificateKeyFile=/etc/key.pem")],
    ["a PostgreSQL certificate file", /cannot name a certificate file/, postgres("sslmode=require&sslrootcert=/etc/passwd")],
    ["an encoded option name", /cannot name a certificate file/, postgres("ssl%72ootcert=/etc/passwd")],
    ["the Google identity of the server", /service account key on this server/, { kind: "bigquery", projectId: "dash-project" }],
    ["the AWS identity of the server", /access key and a secret key/, search],
  ])("refuses %s", (_name, message, config) => {
    expect(() => assertConnectionAllowed(config as ConnectionConfig)).toThrow(message);
  });

  it.each(["mongodb", "documentdb"])("refuses a database of Dash in a %s source", (kind) => {
    const config = { kind, connectionString: "mongodb://u:p@db.example.com/dash?tls=true" };
    expect(() => assertConnectionAllowed(config as ConnectionConfig)).toThrow(/belongs to Dash/);
  });

  it.each([
    ["usual MongoDB options", mongo("retryWrites=true&w=majority&appName=Cluster0&authMechanism=SCRAM-SHA-256&tls=true")],
    ["usual PostgreSQL options", postgres("sslmode=require&application_name=dash")],
    ["OpenSearch with its own keys", { ...search, accessKeyId: "key", secretAccessKey: "secret" }],
  ])("accepts %s", (_name, config) => {
    expect(() => assertConnectionAllowed(config as ConnectionConfig)).not.toThrow();
  });
});
