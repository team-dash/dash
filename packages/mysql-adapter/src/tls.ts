import { X509Certificate } from "node:crypto";
import tls from "node:tls";
import { MYSQL_CA_MAX, QueryValidationError } from "@dash/core";
import type { PoolOptions } from "mysql2/promise";

const CERT_BEGIN = "-----BEGIN CERTIFICATE-----";
const CERT_END = "-----END CERTIFICATE-----";
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

export type MysqlVerify = "none" | "ca" | "identity";

function trustedCertificates(): string[] {
  return tls.getCACertificates("default");
}

function invalidCa(): QueryValidationError {
  return new QueryValidationError("Invalid MySQL CA certificate");
}

/**
 * Return each PEM certificate.
 * Reject a private key, a bad block, and a value that is too large.
 */
export function assertMysqlCa(value: string): string[] {
  const pem = value.trim();
  if (pem.length === 0 || pem.length > MYSQL_CA_MAX || CONTROL.test(pem) || /private key/i.test(pem)) {
    throw invalidCa();
  }
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < pem.length) {
    const begin = pem.indexOf(CERT_BEGIN, cursor);
    if (begin === -1) {
      break;
    }
    const end = pem.indexOf(CERT_END, begin + CERT_BEGIN.length);
    if (end === -1) {
      throw invalidCa();
    }
    const block = pem.slice(begin, end + CERT_END.length);
    const body = block.slice(CERT_BEGIN.length, block.length - CERT_END.length).replace(/\s/g, "");
    if (body.length < 4 || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
      throw invalidCa();
    }
    try {
      const cert = new X509Certificate(block);
      if (cert.raw.length === 0) {
        throw invalidCa();
      }
    } catch (error) {
      if (error instanceof QueryValidationError) {
        throw error;
      }
      throw invalidCa();
    }
    blocks.push(block);
    cursor = end + CERT_END.length;
  }
  if (blocks.length === 0) {
    throw invalidCa();
  }
  return blocks;
}

/**
 * TLS options for the MySQL driver.
 * Set the default CA list so the chain check stays on.
 * The MariaDB adapter sets this same list.
 * `verify: "none"` sets `rejectUnauthorized` to false.
 */
export function mysqlTls(options: {
  enabled: boolean;
  verify?: MysqlVerify;
  ca?: string[];
}): PoolOptions["ssl"] {
  if (!options.enabled) {
    return undefined;
  }
  const verify = options.verify ?? "identity";
  if (verify === "none") {
    return {
      minVersion: "TLSv1.2",
      rejectUnauthorized: false,
      verifyIdentity: false,
    };
  }
  return {
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    verifyIdentity: verify === "identity",
    ca: options.ca ?? trustedCertificates(),
  };
}
