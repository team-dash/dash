import { describe, expect, it } from "vitest";
import { OracleDemoConfigError, demoWriterConfig, readOracleDemoConfig, type DemoEnv } from "./oracle-demo-env.ts";

const PASSWORD = "env-super-secret";
const WALLET_PASSWORD = "wallet-pass-marker";
const PEM = [
  "-----BEGIN ENCRYPTED PRIVATE KEY-----",
  "bm90LWEtcmVhbC13YWxsZXQ=",
  "-----END ENCRYPTED PRIVATE KEY-----",
  "-----BEGIN CERTIFICATE-----",
  "Q0VSVElGSUNBVEVCT0RZ",
  "-----END CERTIFICATE-----",
].join("\n");

function env(overrides: DemoEnv = {}): DemoEnv {
  return {
    ORACLE_DEMO_HOST: "DB.adb.example.oraclecloud.com",
    ORACLE_DEMO_SERVICE_NAME: "demo_high",
    ORACLE_DEMO_USER: "ADMIN",
    ORACLE_DEMO_PASSWORD: PASSWORD,
    ORACLE_DEMO_WALLET_PEM: PEM,
    ORACLE_DEMO_WALLET_PASSWORD: WALLET_PASSWORD,
    ...overrides,
  };
}

describe("readOracleDemoConfig", () => {
  it("uses TCPS, port 1522, and the PEM text", () => {
    const settings = readOracleDemoConfig(env());
    expect(settings).toMatchObject({
      host: "db.adb.example.oraclecloud.com",
      port: 1522,
      service: "demo_high",
      user: "ADMIN",
      password: PASSWORD,
      walletPassword: WALLET_PASSWORD,
    });
    expect(settings.walletPem).toContain("-----BEGIN CERTIFICATE-----");
    expect(demoWriterConfig(settings)).toEqual({
      kind: "oracle",
      host: "db.adb.example.oraclecloud.com",
      port: 1522,
      database: "demo_high",
      user: "ADMIN",
      password: PASSWORD,
      ssl: true,
      walletPem: settings.walletPem,
      walletPassword: WALLET_PASSWORD,
    });
  });

  it("keeps an explicit port", () => {
    expect(readOracleDemoConfig(env({ ORACLE_DEMO_PORT: "2484" })).port).toBe(2484);
  });

  it("names each missing variable and does not require the port", () => {
    expect(() => readOracleDemoConfig({})).toThrow(/ORACLE_DEMO_HOST/);
    expect(() => readOracleDemoConfig(env({ ORACLE_DEMO_WALLET_PEM: "  " }))).toThrow(/Set ORACLE_DEMO_WALLET_PEM/);
    expect(() => readOracleDemoConfig(env({ ORACLE_DEMO_PORT: "" }))).not.toThrow();
  });

  it("omits the password and the wallet from a rejected value", () => {
    const badPem = `not-a-wallet-${PASSWORD}-${WALLET_PASSWORD}`;
    try {
      readOracleDemoConfig(env({ ORACLE_DEMO_WALLET_PEM: badPem }));
      expect.fail("config should throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OracleDemoConfigError);
      const message = (error as Error).message;
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain(WALLET_PASSWORD);
      expect(message).not.toContain("not-a-wallet");
    }
  });
});
