import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CouchbaseConnectionFields,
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
  };

  it("keeps the user and the password on screen in URI mode", () => {
    const html = markup(createElement(OracleConnectionFields, { form, onChange: () => undefined }));
    expect(html).toContain("Connection URI");
    expect(html).toContain(">User<");
    expect(html).toContain(">Password<");
    expect(html).not.toContain(">Host<");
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
