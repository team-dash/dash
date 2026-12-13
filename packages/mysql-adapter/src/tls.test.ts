import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MYSQL_CA_MAX, QueryValidationError, type MysqlConnectionConfig } from "@dash/core";
import { beforeAll, describe, expect, it } from "vitest";
import type { PoolOptions } from "mysql2/promise";
import { mysqlPoolConfig, mysqlSslFromUri } from "./adapter.ts";
import { assertMysqlCa } from "./tls.ts";

type MysqlSslOptions = Exclude<NonNullable<PoolOptions["ssl"]>, string>;

const MARKER = "MYSQLCAMARKER";

function generatedMaterial(commonName: string): { cert: string; key: string } {
  const dir = mkdtempSync(join(tmpdir(), "dash-mysql-ca-"));
  const certPath = join(dir, "ca.pem");
  const keyPath = join(dir, "ca.key");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-nodes",
        "-subj",
        `/CN=${commonName}`,
      ],
      { stdio: "ignore" },
    );
    return {
      cert: readFileSync(certPath, "utf8"),
      key: readFileSync(keyPath, "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sslOf(config: MysqlConnectionConfig): MysqlSslOptions {
  const ssl = mysqlPoolConfig(config).ssl;
  if (ssl === undefined || typeof ssl === "string") {
    throw new Error("Expected TLS options");
  }
  return ssl;
}

describe("MySQL TLS options", () => {
  let caPem = "";
  let secondPem = "";

  beforeAll(() => {
    const first = generatedMaterial("dash-mysql-test-a");
    const second = generatedMaterial("dash-mysql-test-b");
    caPem = first.cert;
    secondPem = second.cert;
  });

  it("verifies the server certificate when SSL is on and no CA is set", () => {
    const config = mysqlPoolConfig({
      kind: "mysql",
      host: "db.example",
      port: 3306,
      database: "analytics",
      user: "reader",
      password: "secret-marker",
      ssl: true,
    });
    const ssl = config.ssl;
    if (ssl === undefined || typeof ssl === "string") {
      throw new Error("Expected TLS options");
    }
    expect(ssl).toMatchObject({
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    expect(Array.isArray(ssl.ca)).toBe(true);
    expect((ssl.ca as string[]).length).toBeGreaterThan(1);
    expect(JSON.stringify(ssl)).not.toContain("secret-marker");
  });

  it("passes a generated CA and still verifies the host name", () => {
    const ssl = sslOf({
      kind: "mysql",
      host: "db.example",
      ssl: true,
      sslCa: `\n${caPem}\n`,
    });
    expect(ssl).toMatchObject({
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    expect(ssl.ca).toEqual(assertMysqlCa(caPem));
    expect(new X509Certificate((ssl.ca as string[])[0]!).subject).toContain("dash-mysql-test-a");
  });

  it("passes each certificate in a bundle", () => {
    const ssl = sslOf({
      kind: "mysql",
      host: "db.example",
      ssl: true,
      sslCa: `${caPem}\n${secondPem}`,
    });
    const blocks = ssl.ca as string[];
    expect(blocks).toHaveLength(2);
    expect(new X509Certificate(blocks[0]!).subject).toContain("dash-mysql-test-a");
    expect(new X509Certificate(blocks[1]!).subject).toContain("dash-mysql-test-b");
  });

  it("rejects a bad CA when the self-signed option is set", () => {
    expect(() =>
      mysqlPoolConfig({
        kind: "mysql",
        host: "db.example",
        ssl: true,
        sslAcceptSelfSigned: true,
        sslCa: `not a certificate ${MARKER}`,
      }),
    ).toThrow(/^Invalid MySQL CA certificate$/);
  });

  it("skips the certificate check when the self-signed option is set", () => {
    const ssl = sslOf({
      kind: "mysql",
      host: "db.example",
      ssl: true,
      sslCa: caPem,
      sslAcceptSelfSigned: true,
    });
    expect(ssl).toEqual({
      minVersion: "TLSv1.2",
      rejectUnauthorized: false,
      verifyIdentity: false,
    });
    expect(ssl).not.toHaveProperty("ca");
  });

  it("keeps TLS off when SSL is off, even with a CA value", () => {
    const config = mysqlPoolConfig({
      kind: "mysql",
      host: "db.example",
      ssl: false,
      sslCa: `not a certificate ${MARKER}`,
    });
    expect(config.ssl).toBeUndefined();
  });

  it("builds URI modes for required, verify CA, and verify identity", () => {
    const required = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader:secret-marker@db.example:3306/analytics?ssl-mode=REQUIRED",
    });
    expect(required).toEqual({
      minVersion: "TLSv1.2",
      rejectUnauthorized: false,
      verifyIdentity: false,
    });
    expect(JSON.stringify(required)).not.toContain("secret-marker");

    const verifyCa = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader@db.example/analytics?ssl-mode=VERIFY_CA",
      sslCa: caPem,
    });
    expect(verifyCa).toMatchObject({
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      verifyIdentity: false,
    });
    expect(new X509Certificate((verifyCa.ca as string[])[0]!).subject).toContain("dash-mysql-test-a");

    const verifyIdentity = sslOf({
      kind: "mysql",
      connectionString:
        "mysql://reader@db.example/analytics?sslMode=VERIFY_IDENTITY&sslca=file.pem",
    });
    expect(verifyIdentity).toMatchObject({
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    expect((verifyIdentity.ca as string[]).length).toBeGreaterThan(1);
    expect(JSON.stringify(verifyIdentity)).not.toContain("file.pem");

    const preferred = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader@db.example/analytics?ssl-mode=PREFERRED",
    });
    expect(preferred).toMatchObject({ rejectUnauthorized: false, verifyIdentity: false });

    const plain = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader@db.example/analytics?ssl=true",
    });
    expect(plain).toMatchObject({ rejectUnauthorized: true, verifyIdentity: true });

    expect(
      mysqlPoolConfig({
        kind: "mysql",
        connectionString: "mysql://reader@db.example/analytics?ssl-mode=DISABLED",
      }).ssl,
    ).toBeUndefined();
  });

  it("lets an explicit false flag keep the host check for a REQUIRED URI", () => {
    const ssl = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader@db.example/analytics?ssl-mode=REQUIRED",
      ssl: true,
      sslAcceptSelfSigned: false,
    });
    expect(ssl).toMatchObject({
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
  });

  it("keeps VERIFY_CA when the self-signed flag is false", () => {
    const ssl = sslOf({
      kind: "mysql",
      connectionString: "mysql://reader@db.example/analytics?ssl-mode=VERIFY_CA",
      sslAcceptSelfSigned: false,
      sslCa: caPem,
    });
    expect(ssl).toMatchObject({
      rejectUnauthorized: true,
      verifyIdentity: false,
    });
    expect(new X509Certificate((ssl.ca as string[])[0]!).subject).toContain("dash-mysql-test-a");
  });

  it("reads the form choice from a URI", () => {
    expect(mysqlSslFromUri("mysql://reader@db.example/analytics?ssl-mode=REQUIRED")).toEqual({
      ssl: true,
      acceptSelfSigned: true,
    });
    expect(mysqlSslFromUri("mysql://reader@db.example/analytics?ssl-mode=VERIFY_IDENTITY")).toEqual({
      ssl: true,
      acceptSelfSigned: false,
    });
    expect(mysqlSslFromUri("mysql://reader@db.example/analytics?ssl-mode=DISABLED")).toEqual({
      ssl: false,
      acceptSelfSigned: false,
    });
    expect(mysqlSslFromUri("mysql://reader@db.example/analytics")).toBeUndefined();
    expect(mysqlSslFromUri("not a uri")).toBeUndefined();
    expect(mysqlSslFromUri("  ")).toBeUndefined();
  });
});

describe("MySQL CA validation", () => {
  it("rejects a bad PEM and does not echo the text", () => {
    const samples = [
      `not a certificate ${MARKER}`,
      `-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n${MARKER}`,
      `-----BEGIN CERTIFICATE-----\n${"A".repeat(MYSQL_CA_MAX)}\n-----END CERTIFICATE-----`,
      `-----BEGIN CERTIFICATE-----\nMIIB\u0000\n-----END CERTIFICATE-----`,
      "-----BEGIN CERTIFICATE-----\nMIIB",
    ];
    for (const sample of samples) {
      let message = "";
      try {
        assertMysqlCa(sample);
      } catch (error) {
        expect(error).toBeInstanceOf(QueryValidationError);
        message = error instanceof Error ? error.message : "";
      }
      expect(message).toBe("Invalid MySQL CA certificate");
      expect(message).not.toContain(MARKER);
      expect(message).not.toContain("AAAA");
    }
  });

  it("rejects a private key and does not echo the key", () => {
    const { key } = generatedMaterial("dash-mysql-test-key");
    const secretLine = key.split("\n").find((line) => /^[A-Za-z0-9+/=]{40,}$/.test(line));
    expect(secretLine).toBeTruthy();
    let message = "";
    try {
      assertMysqlCa(key);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toBe("Invalid MySQL CA certificate");
    expect(message).not.toContain(secretLine);
    expect(message).not.toContain("PRIVATE KEY");
  });
});
