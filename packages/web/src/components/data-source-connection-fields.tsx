import { useState } from "react";
import { MYSQL_CA_MAX, ORACLE_WALLET_PEM_MAX } from "@dash/core";
import {
  oracleHostPatch,
  oracleWalletPatch,
  type CouchbaseFormInput,
  type Neo4jFormInput,
  type OracleFormInput,
} from "~/lib/data-source-config";
import { Field, TextArea, TextInput } from "~/components/ui";

export type SourceKind =
  | "postgres"
  | "mysql"
  | "mariadb"
  | "db2"
  | "hana"
  | "snowflake"
  | "mongodb"
  | "documentdb"
  | "bigquery"
  | "databricks"
  | "redshift"
  | "stripe"
  | "opensearch"
  | "cockroachdb"
  | "couchbase"
  | "neo4j"
  | "cassandra"
  | "oracle"
  | "clickhouse"
  | "dynamodb"
  | "elasticsearch";

const URI_PLACEHOLDER: Record<SourceKind, string> = {
  postgres: "postgres://user:password@localhost:5432/analytics",
  cockroachdb: "cockroachdb://user:password@host:26257/defaultdb?sslmode=verify-full",
  mysql: "mysql://user:password@localhost:3306/analytics",
  mariadb: "mariadb://user:password@localhost:3306/analytics",
  db2: "db2://db2inst1:password@localhost:50000/DASH?schema=DASH",
  hana: "hana://user:password@host:30015/DB?schema=ANALYTICS&encrypt=true&sslValidateCertificate=true",
  oracle: "oracle://user:password@db.adb.region.oraclecloud.com:1522/service_high.adb.oraclecloud.com",
  redshift: "redshift://user:password@cluster.redshift.amazonaws.com:5439/analytics?sslmode=require",
  clickhouse: "https://user:password@host.clickhouse.cloud:8443/analytics",
  snowflake: "snowflake://user:password@account/database/schema?warehouse=COMPUTE_WH",
  mongodb: "mongodb://user:password@host:27017/analytics?authSource=admin",
  documentdb:
    "mongodb://user:password@cluster.us-east-1.docdb.amazonaws.com:27017/analytics?tls=true&replicaSet=rs0&readPreference=secondaryPreferred&retryWrites=false",
  bigquery: "bigquery://project/dataset?location=US&endpoint=http://127.0.0.1:9059",
  databricks:
    "databricks://token:dapi000@adb-000.0.azuredatabricks.net/sql/1.0/warehouses/abc?catalog=main&schema=default",
  stripe: "stripe://sk_test_000@api.stripe.com",
  opensearch: "https://user:password@search-domain.us-east-1.es.amazonaws.com?region=us-east-1",
  couchbase: "couchbase://user:password@127.0.0.1:11210/bucket?scope=_default",
  neo4j: "bolt://user:password@localhost:7687",
  cassandra: "cassandra://user:password@127.0.0.1:9042/analytics?dc=datacenter1",
  dynamodb: "dynamodb://accessKeyId:secretAccessKey@us-east-1",
  elasticsearch: "https://user:password@host:9200",
};

export function ConnectionUriField({
  kind,
  value,
  onChange,
}: {
  kind: SourceKind;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label="Connection URI">
      <TextArea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={URI_PLACEHOLDER[kind]}
        required
        rows={3}
        spellCheck={false}
        autoComplete="off"
        className="min-h-16 font-mono text-[13px]"
      />
    </Field>
  );
}

export function ConnectionModeToggle({
  usingUri,
  onChange,
}: {
  usingUri: boolean;
  onChange: (usingUri: boolean) => void;
}) {
  return (
    <button type="button" className="link" onClick={() => onChange(!usingUri)}>
      {usingUri ? "Enter fields instead" : "Paste a connection URI instead"}
    </button>
  );
}

function sslFromOracleUri(value: string): boolean | undefined {
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/oraclecloud\.com|oraclegovcloud\.(?:com|uk)/i.test(trimmed)) {
    return true;
  }
  if (/(?:^|@)tcps:\/\//i.test(trimmed) || /protocol\s*=\s*tcps/i.test(trimmed)) {
    return true;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "oracle:") {
      return undefined;
    }
    const ssl = url.searchParams.get("ssl")?.toLowerCase();
    if (ssl === "false" || ssl === "0" || ssl === "no") {
      return false;
    }
    if (ssl === "true" || ssl === "1" || ssl === "yes") {
      return true;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function Neo4jConnectionFields({
  form,
  onChange,
}: {
  form: Neo4jFormInput;
  onChange: (patch: Partial<Neo4jFormInput>) => void;
}) {
  const credentialsOptional = form.useConnectionString;
  return (
    <>
      {form.useConnectionString ? (
        <ConnectionUriField
          kind="neo4j"
          value={form.connectionString}
          onChange={(connectionString) => onChange({ connectionString })}
        />
      ) : (
        <div className="grid grid-cols-3 gap-3">
          <Field label="Host">
            <TextInput
              value={form.host}
              onChange={(event) => onChange({ host: event.target.value })}
              required
            />
          </Field>
          <Field label="Port">
            <TextInput
              value={form.port}
              onChange={(event) => onChange({ port: event.target.value })}
              required
            />
          </Field>
          <Field label="Database">
            <TextInput
              value={form.database}
              onChange={(event) => onChange({ database: event.target.value })}
              placeholder="neo4j"
              required
            />
          </Field>
        </div>
      )}
      <Field label="User">
        <TextInput
          value={form.user}
          onChange={(event) => onChange({ user: event.target.value })}
          required={!credentialsOptional}
        />
      </Field>
      <Field label="Password">
        <TextInput
          type="password"
          value={form.password}
          onChange={(event) => onChange({ password: event.target.value })}
          required={!credentialsOptional}
          autoComplete="off"
        />
      </Field>
      {form.useConnectionString ? (
        <p className="text-[13px] text-muted-foreground">
          Enter the user and the password when the URI has none. Dash uses the user and the password
          from the URI when the URI has them.
        </p>
      ) : (
        <>
          <label className="check-row flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.encryption}
              onChange={(event) => onChange({ encryption: event.target.checked })}
            />
            Encrypt the connection and check the server certificate
          </label>
          <p className="text-[13px] text-muted-foreground">
            Turn this on for bolt+s. Leave it off for the local fixture.
          </p>
        </>
      )}
      <ConnectionModeToggle
        usingUri={form.useConnectionString}
        onChange={(useConnectionString) => onChange({ useConnectionString })}
      />
    </>
  );
}

export function OracleConnectionFields({
  form,
  onChange,
}: {
  form: OracleFormInput;
  onChange: (patch: Partial<OracleFormInput>) => void;
}) {
  const [fileError, setFileError] = useState<string | null>(null);
  const walletSet = form.walletPem.trim().length > 0;
  return (
    <>
      {form.useConnectionString ? (
        <ConnectionUriField
          kind="oracle"
          value={form.connectionString}
          onChange={(connectionString) => {
            const ssl = sslFromOracleUri(connectionString);
            onChange({
              connectionString,
              ...(ssl === undefined ? {} : { ssl }),
            });
          }}
        />
      ) : (
        <div className="grid grid-cols-3 gap-3">
          <Field label="Host">
            <TextInput
              value={form.host}
              onChange={(event) => onChange(oracleHostPatch(form, event.target.value))}
              required
            />
          </Field>
          <Field label="Port">
            <TextInput
              value={form.port}
              onChange={(event) => onChange({ port: event.target.value })}
              required
            />
          </Field>
          <Field label="Service name">
            <TextInput
              value={form.database}
              onChange={(event) => onChange({ database: event.target.value })}
              placeholder="FREEPDB1"
              required
            />
          </Field>
        </div>
      )}
      <Field label="User">
        <TextInput
          value={form.user}
          onChange={(event) => onChange({ user: event.target.value })}
          required={!form.useConnectionString}
        />
      </Field>
      <Field label="Password">
        <TextInput
          type="password"
          value={form.password}
          onChange={(event) => onChange({ password: event.target.value })}
          autoComplete="off"
        />
      </Field>
      {form.useConnectionString ? (
        <p className="text-[13px] text-muted-foreground">
          Enter the user and the password when the connection string has none. Leave the fields empty
          to keep a user and a password that are already in the string.
        </p>
      ) : null}
      <Field
        label="Wallet file"
        hint="Download the wallet from the Autonomous Database console. Use ewallet.pem."
      >
        <input
          type="file"
          accept=".pem,text/plain"
          className="block w-full text-[13px]"
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = "";
            if (!file) {
              return;
            }
            if (file.size > ORACLE_WALLET_PEM_MAX) {
              setFileError("The wallet file is too large.");
              return;
            }
            void file.text().then(
              (text) => {
                setFileError(null);
                onChange(oracleWalletPatch(form, text));
              },
              () => {
                setFileError("The wallet file could not be read.");
              },
            );
          }}
        />
      </Field>
      <Field label="Wallet PEM">
        <TextArea
          value={form.walletPem}
          onChange={(event) => {
            setFileError(null);
            onChange(oracleWalletPatch(form, event.target.value));
          }}
          placeholder="Paste ewallet.pem"
          rows={3}
          spellCheck={false}
          autoComplete="off"
          className="min-h-16 font-mono text-[13px]"
        />
      </Field>
      {fileError ? <p className="text-[13px] text-negative">{fileError}</p> : null}
      <Field label="Wallet password" hint="The wallet password is optional.">
        <TextInput
          type="password"
          value={form.walletPassword}
          onChange={(event) => onChange({ walletPassword: event.target.value })}
          autoComplete="off"
        />
      </Field>
      <ConnectionModeToggle
        usingUri={form.useConnectionString}
        onChange={(useConnectionString) =>
          onChange({
            useConnectionString,
            ...oracleWalletPatch(
              { ...form, useConnectionString },
              form.walletPem,
            ),
          })
        }
      />
      <label className="check-row flex items-center gap-2">
        <input
          type="checkbox"
          checked={walletSet || form.ssl}
          disabled={walletSet}
          onChange={(event) => onChange({ ssl: event.target.checked })}
        />
        Use TLS
      </label>
      <p className="text-muted-foreground">
        Oracle Cloud requires TLS and uses port 1522 when the port is omitted. A wallet uses TLS.
        The service name is the Easy Connect service, such as FREEPDB1.
      </p>
    </>
  );
}

/**
 * The CA certificate fields and the self-signed option.
 * The controls stay off until SSL is on.
 */
export function MysqlSslFields({
  ssl,
  sslCa,
  acceptSelfSigned,
  onChange,
}: {
  ssl: boolean;
  sslCa: string;
  acceptSelfSigned: boolean;
  onChange: (patch: { mysqlSslCa?: string; sslAcceptSelfSigned?: boolean }) => void;
}) {
  const [fileError, setFileError] = useState<string | null>(null);
  return (
    <>
      {ssl ? null : (
        <p className="text-[13px] text-muted-foreground">
          Turn on Use SSL to set a CA certificate or to accept a self-signed certificate.
        </p>
      )}
      <Field label="CA certificate file" hint="Upload a PEM file.">
        <input
          type="file"
          accept=".pem,.crt,.cer,text/plain"
          disabled={!ssl}
          className="block w-full text-[13px]"
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = "";
            if (!file) {
              return;
            }
            if (file.size > MYSQL_CA_MAX) {
              setFileError("The CA certificate file is too large.");
              return;
            }
            void file.text().then(
              (text) => {
                setFileError(null);
                onChange({ mysqlSslCa: text });
              },
              () => {
                setFileError("The CA certificate file could not be read.");
              },
            );
          }}
        />
      </Field>
      <Field
        label="CA certificate PEM"
        hint="Leave this empty for the default trust store."
      >
        <TextArea
          value={sslCa}
          onChange={(event) => {
            setFileError(null);
            onChange({ mysqlSslCa: event.target.value });
          }}
          placeholder="Paste a PEM certificate"
          rows={3}
          spellCheck={false}
          autoComplete="off"
          disabled={!ssl}
          className="min-h-16 font-mono text-[13px]"
        />
      </Field>
      {fileError ? <p className="text-[13px] text-negative">{fileError}</p> : null}
      <label className="check-row flex items-center gap-2">
        <input
          type="checkbox"
          checked={acceptSelfSigned}
          disabled={!ssl}
          onChange={(event) => onChange({ sslAcceptSelfSigned: event.target.checked })}
        />
        Accept a self-signed server certificate
      </label>
      <p className="text-[13px] text-muted-foreground">
        This option does not check the server certificate. It is less secure.
      </p>
    </>
  );
}

function BucketField({
  value,
  required,
  onChange,
}: {
  value: string;
  required: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field label="Bucket">
      <TextInput value={value} onChange={(event) => onChange(event.target.value)} required={required} />
    </Field>
  );
}

export function CouchbaseConnectionFields({
  form,
  onChange,
}: {
  form: CouchbaseFormInput;
  onChange: (patch: Partial<CouchbaseFormInput>) => void;
}) {
  return (
    <>
      {form.useConnectionString ? (
        <>
          <ConnectionUriField
            kind="couchbase"
            value={form.connectionString}
            onChange={(connectionString) => onChange({ connectionString })}
          />
          <BucketField
            value={form.bucket}
            required={false}
            onChange={(bucket) => onChange({ bucket })}
          />
        </>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Host">
              <TextInput
                value={form.host}
                onChange={(event) => onChange({ host: event.target.value })}
                required
              />
            </Field>
            <Field label="Port">
              <TextInput
                value={form.port}
                onChange={(event) => onChange({ port: event.target.value })}
                required
              />
            </Field>
            <BucketField value={form.bucket} required onChange={(bucket) => onChange({ bucket })} />
          </div>
          <Field label="Scope">
            <TextInput
              value={form.scope}
              onChange={(event) => onChange({ scope: event.target.value })}
              placeholder="_default"
            />
          </Field>
        </>
      )}
      <Field label="User">
        <TextInput
          value={form.user}
          onChange={(event) => onChange({ user: event.target.value })}
          required={!form.useConnectionString}
        />
      </Field>
      <Field label="Password">
        <TextInput
          type="password"
          value={form.password}
          onChange={(event) => onChange({ password: event.target.value })}
          required={!form.useConnectionString}
          autoComplete="off"
        />
      </Field>
      {form.useConnectionString ? (
        <p className="text-[13px] text-muted-foreground">
          Enter the user, the password, and the bucket when the URI has none. Leave a field empty to
          use the value from the URI. Enter the same value when the URI already has it.
        </p>
      ) : null}
      <ConnectionModeToggle
        usingUri={form.useConnectionString}
        onChange={(useConnectionString) => onChange({ useConnectionString })}
      />
      <label className="check-row flex items-center gap-2">
        <input
          type="checkbox"
          checked={form.tls}
          onChange={(event) => onChange({ tls: event.target.checked })}
        />
        Use TLS
      </label>
    </>
  );
}
