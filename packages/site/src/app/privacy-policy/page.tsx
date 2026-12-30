import type { Metadata } from "next";
import type { ReactNode } from "react";
import { adapters } from "~/content/adapters";
import { pageMetadata } from "~/lib/metadata";
import { contactHref, site } from "~/lib/site";

const description =
  "How Dash handles personal data on the website and in the application. Bracketed text is a placeholder.";

export const metadata: Metadata = pageMetadata({
  title: "Privacy Policy",
  description,
  path: "/privacy-policy/",
});

function Blank({ children }: { children: string }) {
  return (
    <strong className="mx-0.5 inline-block rounded-sm border-2 border-foreground bg-background px-1.5 py-0.5 align-baseline text-[0.8125rem] font-semibold text-foreground">
      {children}
    </strong>
  );
}

function H2({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="mt-12 text-2xl font-semibold tracking-[-0.02em] text-foreground">
      {children}
    </h2>
  );
}

function H3({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 id={id} className="mt-8 text-lg font-semibold text-foreground">
      {children}
    </h3>
  );
}

function H4({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h4 id={id} className="mt-6 text-base font-semibold text-foreground">
      {children}
    </h4>
  );
}

function Para({ children }: { children: ReactNode }) {
  return <p className="mt-4 text-[0.9375rem] leading-7 text-muted-foreground">{children}</p>;
}

function Items({ children }: { children: ReactNode }) {
  return (
    <ul className="mt-4 list-disc space-y-2 pl-5 text-[0.9375rem] leading-7 text-muted-foreground">
      {children}
    </ul>
  );
}

function MailLink() {
  return (
    <a href={contactHref} className="text-link underline underline-offset-4 hover:no-underline">
      {site.contactEmail}
    </a>
  );
}

export default function PrivacyPolicyPage() {
  return (
    <>
      <section className="border-b border-border bg-surface" aria-labelledby="privacy-title">
        <div className="container-x py-14 sm:py-20">
          <div className="max-w-3xl">
            <p className="eyebrow mb-3">Legal</p>
            <h1
              id="privacy-title"
              className="text-[2rem] leading-[1.1] font-semibold tracking-[-0.03em] text-balance text-foreground sm:text-[2.5rem]"
            >
              Privacy Policy
            </h1>
            <p className="mt-4 text-[1.0625rem] leading-7 text-muted-foreground">
              The effective date is <Blank>[EFFECTIVE DATE]</Blank>.
            </p>
          </div>
        </div>
      </section>

      <article className="container-x py-12 sm:py-16">
        <div className="max-w-3xl">
          <p className="rounded-lg border border-border bg-hover px-4 py-3 text-sm leading-6 text-foreground">
            A value in a box is a placeholder. It is not a final fact.
          </p>

          <Para>
            <Blank>[COMPANY LEGAL NAME]</Blank> (&quot;us&quot;, &quot;we&quot;, or &quot;our&quot;)
            operates the Dash website and the Dash application (the &quot;Service&quot;).
          </Para>
          <Para>
            The website address in the site configuration is {site.url}. The development website
            host is dev.dash.io. The development application host is demo.dash.io.
          </Para>
          <Para>
            This page tells you which personal data the Service stores, how the Service uses that
            data, and how you can ask about it.
          </Para>
          <Para>
            The Service uses your data to provide the Service. You agree to this policy when you use
            the Service. This product has no Terms and Conditions page.
          </Para>

          <H2 id="collection">Information Collection And Use</H2>
          <Para>The Service stores the information in this section to provide the Service.</Para>

          <H3 id="types">Types of Data Collected</H3>

          <H4 id="personal-data">Personal Data</H4>
          <Para>
            A Dash Cloud account is stored in a MongoDB database. The connection string is the
            secret <code>DASH_CLOUD_MONGODB_URI</code>. This database is separate from the database
            of a Dash application.
          </Para>
          <Para>An account record stores these fields:</Para>
          <Items>
            <li>Your name.</li>
            <li>Your email address, in lower case, with no spaces at the ends.</li>
            <li>A password hash. The Service does not store the password.</li>
            <li>The organization id.</li>
            <li>The role owner.</li>
            <li>The time when the account was created.</li>
          </Items>
          <Para>
            The password hash uses scrypt. The parameters are N = 16384, r = 8, and p = 1. The salt
            is 16 random bytes. The key is 32 bytes. The stored text has the form{" "}
            <code>scrypt$N$r$p$salt$hash</code>. The application uses the same scrypt form for its
            own passwords.
          </Para>
          <Para>
            An organization record stores the name, the plan, the owner account id, and the creation
            time. A new organization has the plan free. An older organization can have the plan
            cloud. The account page shows that older plan as Free.
          </Para>
          <Para>
            Dash stores a waitlist record in the same MongoDB database, in the collection{" "}
            <code>waitlist</code>. Dash stores a waitlist submit so Dash can contact the person
            about access. A waitlist record stores these fields:
          </Para>
          <Items>
            <li>Your email address, in lower case, with no spaces at the ends.</li>
            <li>Your name, if you give it.</li>
            <li>Your company, if you give it.</li>
            <li>Your note, if you give it.</li>
            <li>The status pending.</li>
            <li>The time when Dash stores the submit.</li>
          </Items>
          <Para>
            A unique index keeps one waitlist row for each email. A second submit for the same email
            does not add a second row. The page shows the same success message in both cases. The
            website sends no email for a waitlist submit.
          </Para>
          <Para>
            A waitlist limit record stores the client address and the submit count. The record lasts
            15 minutes. After 5 submits, the waitlist stops for that address until the window ends.
          </Para>
          <Para>
            A session record stores a SHA-256 hash of the session token, the account id, and the
            expiry. The token itself is only in the cookie <code>dash_cloud_session</code>. A
            session lasts 30 days. A TTL index deletes the session after the expiry.
          </Para>
          <Para>
            A sign-in limit record stores the email and the attempt count. The record lasts 15
            minutes. A correct sign-in deletes the record. After 10 failed attempts, sign-in stops
            for that email until the window ends.
          </Para>
          <Para>
            Password sign-in stays. The optional sign-in is off until <code>AUTH_PASSWORDLESS</code>{" "}
            is true. When the flag is true, a person with an account can ask for one email. The
            email has a link and a 6-digit code. The link and the code each expire in 5 minutes.
          </Para>
          <Para>
            Better Auth checks the link and the code on the Dash Cloud database. It stores a hash of
            the link token and a hash of the code. The collections are <code>auth_user</code>,{" "}
            <code>auth_session</code>, <code>auth_account</code>, and <code>auth_verification</code>
            . They are not the Dash Cloud account or the Dash Cloud session.
          </Para>
          <Para>
            Resend sends that email. The message has the account email, the link, and the code. An
            unknown address sees the same page message. Dash sends no mail for that address.
          </Para>
          <Para>
            A valid link or a valid code creates the <code>dash_cloud_session</code> cookie. Dash
            then deletes the Better Auth session. The product has no password reset. The website
            does not create a public account.
          </Para>
          <Para>
            Dash allows 5 sign-in emails to one address in 15 minutes. The count is in{" "}
            <code>passwordless_send</code>. A TTL index deletes that record after 15 minutes. A code
            allows 3 wrong tries.
          </Para>
          <Para>
            When `DASH_CLOUD_INSTANCES` is off, a Dash Cloud account does not open a workspace. The
            account page shows the account and the organization. When the switch is on, the owner
            can open `/account/instances/`. The Cloud database then stores instance records,
            hostname records, audit rows, backup records, and owner token hashes. A backup stores an
            export of one instance database. The default backup store is the Cloud MongoDB database.
          </Para>
          <Para>
            When `DASH_CLOUD_GATEWAY` is also on, an MCP client can connect to the Cloud gateway.
            The Cloud database then stores OAuth clients, authorization codes, grants, token hashes,
            rate-limit rows, and gateway audit rows. A grant stores the account id, the organization
            id, the instance id, the workspace id, and the scopes. Dash stores a SHA-256 hash of
            each access token and each refresh token. An access token lasts 1 hour. A grant lasts 90
            days. The gateway does not send the Cloud access token to a customer container.
          </Para>
          <Para>
            The Dash application has a separate account system. It stores users in its own MongoDB
            database. The connection string is the secret <code>MONGODB_URI</code>. A user record
            stores the name, the email, the role, the scrypt password hash, and the account state.
          </Para>
          <Para>
            An application session stores a SHA-256 hash of the <code>dash_session</code> token and
            an expiry of 30 days. The application deletes that session when a request presents the
            token after the expiry. The application has no TTL index on sessions. A token that no
            request presents can remain in the database.
          </Para>
          <Para>The application also stores these records when you use the feature:</Para>
          <Items>
            <li>
              API tokens. The record stores a prefix of the token in clear text, a SHA-256 hash of
              the token, the scopes, and an optional expiry. An MCP token also stores the role{" "}
              <code>data_analyst</code> or <code>data_management</code>. An MCP token with no role
              reads as <code>data_analyst</code>. The full token is shown once.
            </li>
            <li>
              OAuth clients. The record stores the client name, the redirect URIs, and a SHA-256
              hash of the client secret. A public client has no secret.
            </li>
            <li>
              OAuth authorization codes. The record stores a SHA-256 hash. The code lasts 5 minutes.
              A TTL index deletes it.
            </li>
            <li>
              OAuth agent tokens. The record stores a SHA-256 hash of the refresh token. An access
              token lasts 1 hour. The agent record lasts 90 days. A refresh moves that time forward.
              The record also stores the role <code>data_analyst</code> or{" "}
              <code>data_management</code>.
            </li>
            <li>
              Invitations. The record stores the email, the role, and a SHA-256 hash of the link
              token. The link lasts 7 days. An administrator sees the link. The product does not
              email the link.
            </li>
            <li>
              Organization settings. The record stores the organization name, the registration
              switch, and the allowed email domains.
            </li>
            <li>Workspaces and members. The records store names, roles, and user ids.</li>
            <li>
              Agent credentials. The collection is <code>agent_credentials</code>. The record stores
              the workspace id, the user id, and the name. It stores a prefix of the secret in clear
              text and a SHA-256 hash of the secret. It stores the tool scopes and the role. The
              role is <code>data_analyst</code> or <code>data_management</code>. It stores the
              expiry, the revoke time, the last-used time, and the creation time.
            </li>
            <li>
              Refresh schedules. The collection is <code>refresh_schedules</code>. The record stores
              the workspace id, the dataset id, the time zone, and the schedule kind. It stores the
              cron expression or the interval in minutes. It stores the enabled state and the group
              label. It stores the next run time, the last due time, and the last run time. It
              stores the user id of the creator.
            </li>
            <li>
              Refresh policies. The collection is <code>refresh_policies</code>. The record stores
              the workspace id and the dataset id. It stores the auto-refresh switch and the
              watermark column name. It stores the schema hash, the data hash, the definition hash,
              and the chart hashes. It stores the current snapshot id. It stores the user id of the
              actor who last changed the record.
            </li>
            <li>
              Dependency edges. The collection is <code>dependency_edges</code>. The record stores
              the workspace id, the kind and the id of each end, the resource name, and the update
              time. An end is a source, a dataset, a chart, or a dashboard.
            </li>
            <li>
              Refresh jobs. The collection is <code>refresh_jobs_v2</code>. The record stores the
              workspace id. It stores the dataset id, and it can store the source id or the widget
              id. It stores the job kind, the status, the trigger, and the attempt count. It stores
              the lease owner, the lease end time, an error code, and the user id of the actor. It
              stores the id of the token or the agent credential when a credential asked.
            </li>
            <li>
              Refresh history. The collection is <code>refresh_history</code>. The record stores the
              workspace id, the dataset id, and the job id. It stores the schema hash, the data
              hash, the definition hash, the snapshot id, and the row count. It stores the status
              and the time.
            </li>
            <li>
              Refresh audit log. The collection is <code>refresh_audit</code>. The record stores the
              workspace id. It stores the user id of the actor, or the text system for a background
              job. It stores the credential id, the action, the target kind, the target id, the
              result, a code, and the time. The Refresh page and the audit tool show these rows to
              members of the workspace.
            </li>
            <li>
              Schema snapshots. The collection is <code>schema_snapshots</code>. The record stores
              the workspace id and the source id or the dataset id. It stores the schema hash and
              the schema text. The schema text lists column names, types, and whether a column can
              be null. A source schema also lists resource names, namespaces, and kinds. The record
              also stores whether the schema came from a sample, and whether the schema was
              truncated. It does not store rows.
            </li>
          </Items>
          <Para>
            The full agent secret is shown once. A new credential expires 90 days after the issue. A
            revoke stores the revoke time. The record stays after the expiry or the revoke.
          </Para>
          <Para>
            The role <code>data_analyst</code> can read refresh data. That role can also report a
            refresh issue. The role <code>data_management</code> can also set a schedule, change
            refresh settings, and ask for a refresh.
          </Para>
          <Para>
            A session uses the Data Management role for the refresh tools. Workspace write rules
            still apply. A token with no role reads as <code>data_analyst</code>.
          </Para>

          <H4 id="data-sources">Connected data sources</H4>
          <Para>
            You can connect a data source in the Dash application. The application stores the
            connection configuration in the MongoDB collection <code>data_sources</code>. The field{" "}
            <code>configEncrypted</code> holds the configuration. The website account database does
            not hold it.
          </Para>
          <Para>
            The value uses AES-256-GCM. The key is the SHA-256 hash of the text{" "}
            <code>dash-aes:</code> plus the secret <code>DASH_SECRET</code>. Each write uses a new
            initialization vector. The stored text has the form <code>v1.iv.tag.ciphertext</code>.
          </Para>
          <Para>
            The encrypted configuration can hold a password and a connection string. It can also
            hold the secrets below.
          </Para>
          <Items>
            <li>
              MySQL can store a CA certificate in <code>sslCa</code> and a self-signed switch.
            </li>
            <li>
              CockroachDB can store a CA certificate in <code>sslCa</code>.
            </li>
            <li>
              DocumentDB can store a CA bundle in <code>caBundle</code>. If you omit it, the adapter
              uses the Amazon RDS CA bundle that ships in the product.
            </li>
            <li>
              Oracle can store a wallet PEM in <code>walletPem</code> and the wallet password in{" "}
              <code>walletPassword</code>.
            </li>
            <li>
              BigQuery can store a service-account email and a private key. If you omit the key, the
              server uses Application Default Credentials.
            </li>
            <li>Databricks can store a personal access token.</li>
            <li>Stripe can store a secret key or a restricted key.</li>
            <li>OpenSearch and DynamoDB can store AWS keys and an optional session token.</li>
            <li>Elasticsearch can store an API key.</li>
            <li>
              Snowflake can store a password and the account, warehouse, database, schema, and role.
            </li>
          </Items>
          <Para>The same encrypted record is used for every adapter that ships:</Para>
          <Items>
            {adapters.map((adapter) => (
              <li key={adapter.id}>
                {adapter.name}. {adapter.note}.
              </li>
            ))}
          </Items>
          <Para>
            TLS fields differ by adapter. Postgres, MariaDB, Db2, Redshift, ClickHouse, and
            Cassandra store an SSL switch. SAP HANA stores an encrypt switch and a certificate check
            switch. MongoDB, Couchbase, and Elasticsearch store a TLS switch. Neo4j stores an
            encryption switch. OpenSearch stores the node address and either basic authentication or
            AWS SigV4.
          </Para>
          <Para>
            The application decrypts the configuration when it connects. The source list does not
            show passwords, private keys, wallet text, or certificate text. The list is built from
            the decrypted configuration at read time. It is not a second stored copy.
          </Para>
          <Para>
            The list can show the host, the database, the user, the port, and the TLS state. A
            DynamoDB list also shows the access key id. It does not show the secret key.
          </Para>
          <Para>
            A live query runs on your data source. The application returns the rows to the caller.
            It does not write those rows to MongoDB. A schema read also runs on your source.
          </Para>
          <Para>
            The application does not write that schema to MongoDB, except in two cases. A saved
            dataset keeps its schema. A dataset save, a schema-hash read, or a refresh job can also
            record a schema snapshot.
          </Para>
          <Para>
            The application keeps an open adapter in memory for a data source. That cache holds the
            connection. It does not hold query rows. The process clears the cache when it closes the
            adapters.
          </Para>
          <Para>The application writes query rows only in these cases:</Para>
          <Items>
            <li>
              A merged dataset stores the schema, the row count, the merge spec, and the source
              names in the collection <code>datasets</code>. It can store a prompt. It stores the
              auto-refresh switch, the current snapshot id, and the snapshot id list. The rows are
              in <code>dataset_rows</code>, in groups of 200, and a new row group stores a snapshot
              id. One dataset can hold 100,000 rows, and one string cell can hold 1,000 characters.
              A delete removes the dataset, its rows, and its dependency edges.
            </li>
            <li>
              A snapshot widget stores up to 1,000 rows on the dashboard document. Those rows do not
              refresh.
            </li>
            <li>
              A query widget stores the query. It does not store the rows. The application reads the
              source when the dashboard renders.
            </li>
            <li>
              A merge preview stays in the memory of the server process. The application writes the
              rows after you confirm the import.
            </li>
          </Items>
          <Para>
            When a refresh writes new dataset rows, the application keeps at most 3 versions of a
            dataset. It deletes the older versions.
          </Para>
          <Para>
            An export writes dataset rows to a data source that the workspace selects. The
            preference stores the data source id and the target name on the workspace. The
            destination is your source.
          </Para>

          <H4 id="sample-data">Sample data</H4>
          <Para>
            An administrator can load sample data only when <code>DEMO_ENVIRONMENT</code> is true.
            The development application Worker sets that variable to true. The sample company is
            Fernway, Inc. The code marks that company as fictional. The rows are synthetic.
          </Para>
          <Para>
            The writers insert the rows into a data source that you connected. They do not insert
            the rows into the Dash account database. The writers that ship are Postgres, MySQL,
            MongoDB, BigQuery, Neo4j, Oracle, and Snowflake.
          </Para>
          <Para>
            Each seeded area has an ownership record named <code>dash_seed_manifest</code>.
            Postgres, MySQL, and Snowflake use a table with that name in the <code>fernway_</code>{" "}
            database or schema. Oracle uses the table{" "}
            <code>fernway_&lt;domain&gt;_dash_seed_manifest</code>. BigQuery uses that table in the{" "}
            <code>fernway_</code> dataset. MongoDB uses a collection with that name. Neo4j uses a
            node with that label, and each seed node has the property <code>_dash_seed</code>.
          </Para>
          <Para>
            A removal drops only the objects that the manifest lists. The manifest note says that
            the data is sample data and that you can drop it. The seed state in the application
            database stores the user id of the person who started the run, the status, and the
            source names. It does not store source passwords.
          </Para>

          <H4 id="usage-data">Usage Data</H4>
          <Para>
            The application code does not record your IP address, your browser, or a page-view
            count. The website waitlist limit stores the client address for 15 minutes. The website
            Worker and the application Worker turn on Cloudflare Workers Logs and invocation logs.
            Each container also turns on log collection. This repository does not list the fields in
            those logs.
          </Para>
          <Para>
            Cloudflare sqlite storage backs the container object. The application code does not
            write accounts, sessions, or credentials there.
          </Para>
          <Para>
            This repository does not state how long Cloudflare keeps the logs. The log period is{" "}
            <Blank>[LOG RETENTION PERIOD]</Blank>.
          </Para>

          <H4 id="cookies">Tracking &amp; Cookies Data</H4>
          <Para>
            The Service uses a session cookie on each host. It does not use a cookie that tracks
            you, a cookie that stores a preference, or a cookie for ads.
          </Para>
          <Para>
            The website sets <code>dash_cloud_session</code>. The cookie is HttpOnly and
            SameSite=Lax. In production the cookie is Secure. The path is /. The cookie expires
            after 30 days.
          </Para>
          <Para>The value is 32 random bytes. The database stores only the SHA-256 hash.</Para>
          <Para>
            When the flag is on, Better Auth sets a short-lived cookie named{" "}
            <code>dash_cloud_auth.session_token</code>. Production adds the prefix{" "}
            <code>__Secure-</code>.
          </Para>
          <Para>
            The application sets <code>dash_session</code> with the same flags. The maximum age is
            30 days.
          </Para>
          <Para>
            The website follows the color scheme of your device. It does not store that choice. The
            application can store the choice light, dark, or system in local storage under the key{" "}
            <code>dash:appearance</code>. That value stays in your browser. The server does not
            receive it.
          </Para>
          <Para>
            You can refuse cookies in your browser. Without the session cookie, you cannot stay
            signed in.
          </Para>

          <H4 id="beacons">Cookies and Web Beacons</H4>
          <Para>
            The Service does not load an ad script, a web beacon, or a third-party cookie. The
            repository has no analytics script.
          </Para>

          <H2 id="sms">Mobile Information and SMS Messaging</H2>
          <Para>
            The Service does not ask for a mobile phone number. The Service does not send SMS
            messages. The waitlist on the website asks for your email. Name, company, and note are
            optional.
          </Para>

          <H2 id="use">Use of Data</H2>
          <Para>
            <Blank>[COMPANY LEGAL NAME]</Blank> uses the data for these purposes.
          </Para>
          <Items>
            <li>Dash keeps an account that already exists.</li>
            <li>Dash stores a waitlist submit and uses it to contact you about access.</li>
            <li>Dash signs you in and signs you out.</li>
            <li>Dash sends a sign-in email when you ask and AUTH_PASSWORDLESS is true.</li>
            <li>Dash limits failed sign-in attempts.</li>
            <li>Dash shows your organization and its plan.</li>
            <li>
              Dash connects a data source that you configure and runs a query that you request.
            </li>
            <li>Dash saves a dashboard, a dataset, or a snapshot that you save.</li>
            <li>
              Dash stores refresh schedules, refresh policies, dependency edges, schema snapshots,
              and a refresh audit log for a workspace.
            </li>
            <li>Dash writes sample data into a source when an administrator starts a seed.</li>
            <li>Dash returns names, schemas, and rows to an MCP client that you connect.</li>
            <li>Dash exports rows to a data source that the workspace selects.</li>
            <li>Dash answers a message that you send to the contact address.</li>
            <li>Dash runs the website and the application.</li>
          </Items>
          <Para>
            The product has no feature that sells personal information. It has no feature for ads.
          </Para>

          <H2 id="legal-bases">Legal Bases Under the GDPR</H2>
          <Para>
            This repository does not record a formal decision on legal bases. The notes below match
            the features in the code. The review note is <Blank>[LEGAL BASIS REVIEW]</Blank>.
          </Para>
          <Items>
            <li>
              We rely on a contract for the account, the session, the organization, and the
              workspace features that you request.
            </li>
            <li>
              We rely on legitimate interests for the sign-in limit, the session hash, and host logs
              for security.
            </li>
            <li>
              We rely on legitimate interests to store a waitlist submit and to limit waitlist
              submits by the client address.
            </li>
          </Items>
          <Para>
            The Service has no consent banner. The session cookie is necessary to keep you signed
            in. The Service does not use that cookie for ads.
          </Para>

          <H2 id="transfer">Transfer Of Data</H2>
          <Para>
            This repository does not state the country where the servers or the MongoDB host run.
            The region is <Blank>[HOSTING REGION]</Blank>.
          </Para>
          <Para>
            Cloudflare and the MongoDB host can store data outside your country. The connection
            strings are secrets. The Worker config does not name the host. Project notes refer to
            MongoDB Atlas for database users and as a planned cost. The config does not set an Atlas
            host. This policy says &quot;MongoDB database hosting&quot; for that reason.
          </Para>
          <Para>
            The host name is <Blank>[MONGODB HOST]</Blank>.
          </Para>
          <Para>
            A self-hosted Dash stores its data in the database that the operator configures. The
            website code and the application code do not send a telemetry event to Dash. This
            operator does not receive the data of a self-hosted copy.
          </Para>
          <Para>
            This repository does not name a transfer safeguard. The safeguard is{" "}
            <Blank>[TRANSFER SAFEGUARD]</Blank>.
          </Para>

          <H2 id="disclosure">Disclosure Of Data</H2>
          <Para>
            The Service discloses personal data to the providers under Service Providers. It also
            sends a query, a schema request, or an export to a data source that you connect. That
            source is yours.
          </Para>
          <Para>
            An MCP client that you connect can receive source names, schemas, up to five sample
            rows, query rows, a merge preview, and dataset links. A refresh tool can also return
            refresh status, history, audit rows, and dependency edges. Dash does not choose the AI
            product that runs that client.
          </Para>

          <H3 id="legal-requirements">Legal Requirements</H3>
          <Para>
            <Blank>[COMPANY LEGAL NAME]</Blank> can disclose personal data when a law requires the
            disclosure, or when the disclosure is necessary for one of these reasons:
          </Para>
          <Items>
            <li>The disclosure complies with a legal obligation.</li>
            <li>
              The disclosure protects the rights or the property of{" "}
              <Blank>[COMPANY LEGAL NAME]</Blank>.
            </li>
            <li>The disclosure supports an investigation of abuse of the Service.</li>
            <li>The disclosure protects a person.</li>
            <li>The disclosure responds to a legal claim.</li>
          </Items>

          <H2 id="retention">Data Retention</H2>
          <Para>The code sets these periods:</Para>
          <Items>
            <li>A website session expires after 30 days. A TTL index then deletes it.</li>
            <li>A website sign-in limit record expires after 15 minutes.</li>
            <li>A waitlist limit record expires after 15 minutes.</li>
            <li>
              An application session expires after 30 days. The application deletes it when a
              request presents that token after the expiry.
            </li>
            <li>An invitation link expires after 7 days.</li>
            <li>A sign-in link expires after 5 minutes. A sign-in code expires after 5 minutes.</li>
            <li>A passwordless_send record expires after 15 minutes.</li>
            <li>An OAuth code expires after 5 minutes. A TTL index deletes it.</li>
            <li>An OAuth access token expires after 1 hour.</li>
            <li>An OAuth agent record expires after 90 days unless a refresh extends it.</li>
            <li>An agent credential expires 90 days after the issue. The record stays.</li>
            <li>
              A schema snapshot expires 90 days after it is written. A TTL index then deletes it.
            </li>
          </Items>
          <Para>
            The code does not set a retention period for accounts, organizations, waitlist records,
            data sources, dashboards, datasets, or host logs.
          </Para>
          <Para>
            The code does not set a retention period for agent credentials, refresh schedules,
            refresh policies, or dependency edges.
          </Para>
          <Para>
            The code does not set a retention period for refresh jobs, refresh history, or the
            refresh audit log.
          </Para>
          <Para>The product has no control that deletes a Dash Cloud account.</Para>
          <Para>
            The account period is <Blank>[ACCOUNT RETENTION]</Blank>. The dataset period is{" "}
            <Blank>[DATASET RETENTION]</Blank>.
          </Para>
          <Para>
            You can delete a data source, a dashboard, or a dataset in the application. A dataset
            delete also deletes its rows and its dependency edges.
          </Para>
          <Para>
            A dataset delete does not delete the refresh schedule or the refresh policy. It does not
            delete the refresh jobs, the refresh history, or the refresh audit rows. It does not
            delete the schema snapshots for that dataset.
          </Para>
          <Para>
            A data source delete also deletes its dependency edges. It does not delete the refresh
            jobs or the schema snapshots for that source. A dashboard delete also deletes its
            dependency edges.
          </Para>

          <H2 id="security">Security Of Data</H2>
          <Para>
            The Service protects passwords with scrypt. It protects session tokens, API tokens,
            agent credentials, and invitation tokens with SHA-256. It protects data-source secrets
            with AES-256-GCM. Session cookies are HttpOnly. A MongoDB connection string cannot turn
            off TLS verification. Website sign-in stops after 10 failures in 15 minutes.
          </Para>
          <Para>
            No method of transmission or storage is completely secure.{" "}
            <Blank>[COMPANY LEGAL NAME]</Blank> cannot guarantee absolute security.
          </Para>

          <H2 id="providers">Service Providers</H2>
          <Para>
            The providers below handle data for the Service. A provider can access the data only to
            perform its task.
          </Para>
          <Items>
            <li>
              Cloudflare provides Workers, Containers, Durable Objects, custom domains, source maps,
              and Workers Logs. The website Worker is dash-site-development. The application Worker
              is dash-development.
            </li>
            <li>
              MongoDB database hosting holds one database for Dash Cloud accounts. Each application
              has its own database. The host is not named in the Worker config.
            </li>
            <li>
              Dash sends credentials only to a data source that you connect, so that the source can
              run your query. A Stripe source sends the API key only to the Stripe API origin that
              you set. The default origin is https://api.stripe.com. The product does not collect a
              payment card.
            </li>
            <li>
              Resend sends the sign-in email when AUTH_PASSWORDLESS is true. The message has your
              email address, the link, and the code. Resend does not receive your password.
            </li>
          </Items>
          <Para>
            The product does not call an AI or LLM provider. The merge engine runs inside the
            application. If a caller sends a prompt, Dash keeps that text with the merge preview in
            process memory. After you confirm the import, Dash stores the text on the dataset. The
            limit is 8,000 characters. Dash does not send that prompt to a model.
          </Para>
          <Para>
            MCP tools return results to the client that calls them. The tool{" "}
            <code>describe_sources</code> can return a schema and a sample of rows. The tool{" "}
            <code>query_data</code> returns query rows. You choose the provider of that client.
          </Para>

          <H3 id="analytics">Analytics</H3>
          <Para>
            The Service does not use an analytics provider. The repository has no analytics script.
          </Para>

          <H2 id="rights">Your Rights</H2>
          <Para>
            You can ask <Blank>[COMPANY LEGAL NAME]</Blank> to act on your personal data. Write to{" "}
            <MailLink />. The product has no privacy-request form.
          </Para>

          <H3 id="gdpr-rights">Rights under the GDPR</H3>
          <Para>You can ask us for these actions.</Para>
          <Items>
            <li>Ask us to confirm whether we hold data about you.</li>
            <li>Ask us to correct your data.</li>
            <li>Ask us to delete your data.</li>
            <li>Ask us to limit the use of your data.</li>
            <li>Ask us to give you a copy of your data.</li>
            <li>Ask us to stop a use that is based on legitimate interests.</li>
            <li>Send a complaint to a supervisory authority.</li>
          </Items>
          <Para>
            This repository does not name the supervisory authority. The authority is{" "}
            <Blank>[SUPERVISORY AUTHORITY]</Blank>.
          </Para>
          <Para>
            The product has no control that exports or deletes a Dash Cloud account. We will handle
            a request that you send by email. This repository does not state the response time. The
            response time is <Blank>[RESPONSE TIME]</Blank>.
          </Para>

          <H3 id="ccpa">Rights under the CCPA and the CPRA</H3>
          <Para>
            This repository does not state whether <Blank>[COMPANY LEGAL NAME]</Blank> is a business
            under the CCPA. The status is <Blank>[CCPA STATUS]</Blank>.
          </Para>
          <Para>
            The product does not sell personal information. It does not share personal information
            for cross-context ads. You can ask for the categories of personal information, the
            sources, the purpose, and the categories of recipients. You can ask us to delete your
            personal information and to correct it. We will not treat you differently because you
            made a request.
          </Para>
          <Para>
            Send a request by email to <MailLink />. The product has no form for an authorized
            agent. The process is <Blank>[AUTHORIZED AGENT PROCESS]</Blank>.
          </Para>

          <H2 id="other-sites">Links To Other Sites</H2>
          <Para>
            The Service links to other sites, such as the repository at{" "}
            <a
              href={site.github}
              className="text-link underline underline-offset-4 hover:no-underline"
            >
              {site.github}
            </a>
            . Those sites are not operated by us. Read the privacy policy of each site. We do not
            control those sites.
          </Para>

          <H2 id="children">Children&apos;s Privacy</H2>
          <Para>
            The Service is not for a person under <Blank>[MINIMUM AGE]</Blank>. The product does not
            ask for an age. We do not knowingly collect personal data from a child. If you are a
            parent and you believe that a child gave us personal data, email <MailLink />. If we
            learn that we collected that data, we will delete it.
          </Para>

          <H2 id="changes">Changes To This Privacy Policy</H2>
          <Para>
            We can update this policy. We will post the new policy on this page, and we will change
            the effective date. The product does not email a notice of a policy change. This page is
            the notice. An extra notice method is <Blank>[CHANGE NOTICE]</Blank>.
          </Para>
          <Para>
            Review this page for changes. A change applies when it is posted on this page.
          </Para>

          <H2 id="contact">Contact Us</H2>
          <Para>Contact us if you have a question about this policy.</Para>
          <Para>
            Send email to <MailLink />.
          </Para>
          <Para>
            The legal name is <Blank>[COMPANY LEGAL NAME]</Blank>.
          </Para>
          <Para>
            The address is <Blank>[COMPANY ADDRESS]</Blank>.
          </Para>
          <Para>
            The data protection officer is <Blank>[DATA PROTECTION OFFICER]</Blank>.
          </Para>
          <Para>
            The EU or UK representative is <Blank>[EU OR UK REPRESENTATIVE]</Blank>.
          </Para>
        </div>
      </article>
    </>
  );
}
