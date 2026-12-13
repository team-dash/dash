/** @vitest-environment happy-dom */
import { MYSQL_CA_MAX, ORACLE_WALLET_PEM_MAX } from "@dash/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { OracleFormInput } from "~/lib/data-source-config";
import {
  CouchbaseConnectionFields,
  MysqlSslFields,
  Neo4jConnectionFields,
  OracleConnectionFields,
} from "./data-source-connection-fields.tsx";

function markup(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(node);
}

function passwordInput(html: string): string {
  return html.match(/<input type="password"[^>]*>/)?.[0] ?? "";
}

describe("Neo4jConnectionFields", () => {
  const form = {
    useConnectionString: true,
    connectionString: "neo4j+s://example.databases.neo4j.io",
    host: "localhost",
    port: "7687",
    database: "neo4j",
    user: "neo4j",
    password: "",
    encryption: false,
  };

  it("keeps the user and the password on screen in URI mode", () => {
    const html = markup(createElement(Neo4jConnectionFields, { form, onChange: () => undefined }));
    expect(html).toContain("Connection URI");
    expect(html).toContain(">User<");
    expect(html).toContain(">Password<");
    expect(html).toContain("neo4j+s://example.databases.neo4j.io");
    expect(html).not.toContain(">Host<");
    expect(passwordInput(html)).not.toContain("required");
  });

  it("keeps the host fields in field mode", () => {
    const html = markup(
      createElement(Neo4jConnectionFields, {
        form: { ...form, useConnectionString: false },
        onChange: () => undefined,
      }),
    );
    expect(html).toContain(">Host<");
    expect(html).toContain(">User<");
    expect(html).toContain(">Password<");
    expect(html).not.toContain("Connection URI");
    expect(passwordInput(html)).toContain("required");
  });
});

describe("OracleConnectionFields", () => {
  const form = {
    useConnectionString: true,
    connectionString: "oracle://db.example:1521/FREEPDB1",
    host: "localhost",
    port: "1521",
    database: "",
    user: "",
    password: "",
    ssl: false,
    walletPem: "",
    walletPassword: "",
  };

  it("keeps the user, the password, and the wallet on screen in URI mode", () => {
    const html = markup(createElement(OracleConnectionFields, { form, onChange: () => undefined }));
    expect(html).toContain("Connection URI");
    expect(html).toContain(">User<");
    expect(html).toContain(">Password<");
    expect(html).toContain(">Wallet file<");
    expect(html).toContain(">Wallet PEM<");
    expect(html).toContain(">Wallet password<");
    expect(html).toContain('type="file"');
    expect(html).toContain("ewallet.pem");
    expect(html).not.toContain(">Host<");
    expect(html.match(/type="password"/g)).toHaveLength(2);
  });

  it("keeps the wallet in field mode", () => {
    const html = markup(
      createElement(OracleConnectionFields, {
        form: { ...form, useConnectionString: false },
        onChange: () => undefined,
      }),
    );
    expect(html).toContain(">Host<");
    expect(html).toContain(">Wallet file<");
    expect(html).toContain(">Wallet PEM<");
    expect(html).toContain(">Wallet password<");
    expect(html).toContain('type="file"');
    expect(html).toContain("Download the wallet from the Autonomous Database console.");
    expect(html).not.toContain("Connection URI");
  });

  it("loads a wallet file and rejects a file that is too large", async () => {
    const pem = [
      "-----BEGIN ENCRYPTED PRIVATE KEY-----",
      "bm90LWEtcmVhbC13YWxsZXQ=",
      "-----END ENCRYPTED PRIVATE KEY-----",
    ].join("\n");
    const patches: Partial<OracleFormInput>[] = [];
    const container = document.createElement("div");
    const root = createRoot(container);
    const fields = {
      useConnectionString: false,
      connectionString: "",
      host: "db.internal",
      port: "1521",
      database: "FREEPDB1",
      user: "reader",
      password: "",
      ssl: false,
      walletPem: "",
      walletPassword: "",
    };
    await act(async () => {
      root.render(
        createElement(OracleConnectionFields, {
          form: fields,
          onChange: (patch) => patches.push(patch),
        }),
      );
    });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([pem], "ewallet.pem", { type: "text/plain" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches.at(-1)).toEqual({ walletPem: pem, ssl: true, port: "1522" });

    patches.length = 0;
    const huge = new File([new Uint8Array(ORACLE_WALLET_PEM_MAX + 1)], "ewallet.pem");
    Object.defineProperty(input, "files", { configurable: true, value: [huge] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches).toEqual([]);
    expect(container.textContent).toContain("The wallet file is too large.");
    await act(async () => {
      root.unmount();
    });
  });
});

describe("MysqlSslFields", () => {
  it("keeps the CA fields on screen when SSL is off", () => {
    const html = markup(
      createElement(MysqlSslFields, {
        ssl: false,
        sslCa: "",
        acceptSelfSigned: false,
        onChange: () => undefined,
      }),
    );
    expect(html).toContain(">CA certificate file<");
    expect(html).toContain(">CA certificate PEM<");
    expect(html).toContain("Paste a PEM certificate");
    expect(html).toContain("Accept a self-signed server certificate");
    expect(html).toContain("Turn on Use SSL to set a CA certificate or to accept a self-signed certificate.");
    expect(html).toContain("disabled");
    expect(html).not.toContain("checked");
  });

  it("shows the CA file, the PEM field, and the self-signed option when SSL is on", () => {
    const html = markup(
      createElement(MysqlSslFields, {
        ssl: true,
        sslCa: "",
        acceptSelfSigned: false,
        onChange: () => undefined,
      }),
    );
    expect(html).toContain(">CA certificate file<");
    expect(html).toContain(">CA certificate PEM<");
    expect(html).toContain('type="file"');
    expect(html).toContain("Paste a PEM certificate");
    expect(html).toContain("Accept a self-signed server certificate");
    expect(html).toContain("It is less secure.");
    expect(html).not.toContain("Turn on Use SSL");
    expect(html).not.toContain("disabled");
    expect(html).not.toContain("checked");
  });

  it("loads a CA file and rejects a file that is too large", async () => {
    const pem = "-----BEGIN CERTIFICATE-----\nTVlTUUxDQU1BUktFUg==\n-----END CERTIFICATE-----";
    const patches: Array<{ mysqlSslCa?: string; sslAcceptSelfSigned?: boolean }> = [];
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(
        createElement(MysqlSslFields, {
          ssl: true,
          sslCa: "",
          acceptSelfSigned: false,
          onChange: (patch) => patches.push(patch),
        }),
      );
    });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([pem], "ca.pem", { type: "text/plain" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches.at(-1)).toEqual({ mysqlSslCa: pem });

    patches.length = 0;
    const huge = new File([new Uint8Array(MYSQL_CA_MAX + 1)], "ca.pem");
    Object.defineProperty(input, "files", { configurable: true, value: [huge] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(patches).toEqual([]);
    expect(container.textContent).toContain("The CA certificate file is too large.");
    await act(async () => {
      root.unmount();
    });
  });
});

describe("CouchbaseConnectionFields", () => {
  const form = {
    useConnectionString: true,
    connectionString: "couchbases://cb.example.cloud.couchbase.com",
    host: "localhost",
    port: "11210",
    bucket: "",
    scope: "_default",
    user: "",
    password: "",
    tls: false,
  };

  it("keeps the user, the password, and the bucket on screen in URI mode", () => {
    const html = markup(
      createElement(CouchbaseConnectionFields, { form, onChange: () => undefined }),
    );
    expect(html).toContain("Connection URI");
    expect(html).toContain(">User<");
    expect(html).toContain(">Password<");
    expect(html).toContain(">Bucket<");
    expect(html).not.toContain(">Host<");
    expect(passwordInput(html)).not.toContain("required");
  });

  it("keeps the host and the scope in field mode", () => {
    const html = markup(
      createElement(CouchbaseConnectionFields, {
        form: { ...form, useConnectionString: false },
        onChange: () => undefined,
      }),
    );
    expect(html).toContain(">Host<");
    expect(html).toContain(">Scope<");
    expect(html).toContain(">Bucket<");
    expect(html).not.toContain("Connection URI");
  });
});
