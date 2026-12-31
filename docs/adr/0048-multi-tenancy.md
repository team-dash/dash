# ADR 0048: Multi-tenancy

## Status

Accepted. [ADR 0049](0049-one-database.md) replaces these parts: the option, the databases, `main`, the move of an existing install, and the switch.
[ADR 0050](0050-system-admins.md) replaces the operators.
The parts about accounts, outbound connections, limits, the scheduler, and encryption stay correct.

## Context

One Dash install holds one organization.
We want one deployment to serve many organizations on one address.
`demo.dash.io` is the development address, and `cloud.dash.io` is the production address.
The primary goal is that one organization can never read the data of a different one.

[ADR 0040](0040-cloud-control-plane.md) and [ADR 0043](0043-cloud-instance-provisioning.md) give each customer a separate instance with its own address.
That product stays separate from this one.

## Options

1. Keep one database, and add an `organizationId` filter to each query.
2. Give each organization its own databases, in one process.
3. Run one process for each organization.

With option 1, one missed filter shows the data of a different customer.
About 180 calls must all stay correct.
Option 3 has the strongest isolation and the highest cost for each customer.
Dash Cloud instances already use it.

## Decision

Use option 2.

### Databases

The name in `MONGODB_URI` is the base name. For `/dash`, the databases are:

| Database | Contents |
| --- | --- |
| `dash_control` | The organization registry |
| `dash_accounts` | Accounts, sessions, and OAuth clients |
| `dash_o_<id>` | The settings, members, credentials, and sources of one organization |
| `dash_d_<id>` | The datasets, dashboards, and refresh records of one organization |

The server chooses each name. A request cannot supply one.
One unique index covers both names of all organizations.
An organization id has 16 hexadecimal characters.

`DASH_DATA_MONGODB_URI` can put the data databases on a different cluster.
Dash records where the data is.
If the variable does not agree with the record, Dash does not start.
Without that check, a changed variable shows old data or no data.

### Context

Each request and each scheduled job runs in an `AsyncLocalStorage` context that holds one organization.
`getDb()` and `getDataDb()` read that context.
Without a context, both throw. There is no default organization.
The context is on `globalThis`, because the built server has two copies of each server module.

### The organization of a request

A browser request names its organization in the `x-dash-organization-id` header.
A token, an OAuth code, and an invitation link contain the organization id.
The id is a hint and not a proof.
Dash looks for the credential, the membership, and the role in the database of that organization on each request.
A token with a changed organization id gets a 401.
The router ignores the case of a path and decodes it. Dash refuses a path that the router reads as a different route, so the checks before the router stay correct.
A session for an organization that the person is not a member of gets a 404.

A token without an organization id belongs to the first organization, `main`.
Old and new tokens have different lengths. Dash uses the length to tell them apart.

### Accounts

A person has one account for all organizations. The account proves the identity only.
The database of each organization holds its members and their roles.
A person cannot register an account with no invitation.

An admin sees the link of each invitation. That admin can create the first account for an email of a different person.
For this reason, Dash sends the link only to the invited address, and the admin does not see it.
A person confirms the address of an account before the first sign-in.
A confirmation link also needs the password, so a person who opens a wrong link confirms nothing.
An invitation is valid only while its sender is an admin.
The link in an email uses `DASH_PUBLIC_URL`. A request can contain a false host.

Dash limits sign-in attempts for one address, for one email from one address, and for one email in total.
The total limit is higher. A caller needs many addresses to lock out a different person.
A person with a session has a separate count for the password check.

An install with one organization can use the same email functions with `DASH_EMAIL_VERIFICATION=true`.

### Operators

An operator creates, suspends, and deletes organizations at `/operator`.
Operator accounts, sessions, and records are in `dash_control`, and not in the account database.
No customer account can become an operator, and an operator account opens no organization.
The first operator uses a link. `DASH_SECRET` signs the link, so the server needs no other setting.
The link works one time, for 24 hours. The command can set a different time, up to 7 days.
A person who gets only `DASH_SECRET` can make an operator. A network rule in front of `/operator*` reduces this risk.
Dash refuses a signed link when `DASH_SECRET` has the public example value.

A session lasts 30 minutes. Each change needs the password again.
Dash writes the audit line before the change. If that write fails, the change does not start.

A deleted organization stops immediately, and Dash removes its data after 30 days.
After that time, nobody can stop the deletion.
Before the removal, Dash compares the data database with its record. A wrong `DASH_DATA_MONGODB_URI` stops the removal.
Dash removes the data key first. After that step, no copy of the connection settings can be decrypted from this database.
The first organization, `main`, cannot be deleted, because its database is the base database.

### Outbound connections

An organization admin chooses the host of a data source.
Dash therefore examines the address of each outbound socket when it connects.
A development server accepts loopback, because the local sample sources use it.
In production, Dash refuses loopback, private, link-local, and metadata addresses, and its own MongoDB servers.
Dash also separates the connection pools of Node by organization, so that no organization can use an open connection of a different one.
An operator can open a private network for one organization. Metadata addresses and the MongoDB servers of Dash stay closed.
The SAP HANA, Couchbase, and Db2 drivers are native code, and the check cannot see them.
Those sources stay off in multi-tenant mode.

A driver can also find credentials on the server, and send them to the server of a customer.
Thus, each source needs its own credentials. Dash refuses the default Google and AWS credentials.
For MongoDB, Dash accepts only a list of connection options, and only password authentication.
A connection string cannot name a file on the server.

### Limits

Each organization has limits for queries at the same time, queued jobs, data sources, and dataset rows.
The cache of data source connections holds 50 entries for each organization and 500 in total.
One organization thus cannot use all of a shared server.

### Scheduler

`DASH_SCHEDULER` selects the timers of the server, an external scheduler, or nothing.
An external scheduler sends `POST /api/system/tick` with a shared secret.
We did not select a job service, because each cloud has one, and the jobs are already in the database with leases.
The request has no input, so the secret cannot select an organization or a job.
The reply has only numbers and times. One call does the work of all organizations, and starts at a different one each time.
A job that takes too long delays only its own organization.

### Encryption

Each organization has its own random data key.
A key that Dash derives from `DASH_SECRET` encrypts the data key.
The organization id and the source id are authenticated data.
A ciphertext in a different record or a different organization does not decrypt.

### The move of an existing install

At the first start in multi-tenant mode, Dash registers the existing database as `main`.
It copies the accounts and the OAuth clients. The originals stay.
Only `main` can read connection settings in the old format, which names no organization.
If a different account already has the email of a member, Dash does not join the two.

The database records the mode. A start with `DASH_MULTI_TENANCY=false` then stops.
Without that check, the first visitor of an empty single-organization database becomes its administrator.
`pnpm org single` copies the sign-in details back and removes the record.

### The switch

`DASH_MULTI_TENANCY` is on by default. The value `false` selects one organization, as before.
Until `cloud.dash.io` starts, a production server is multi-tenant only when both `DASH_MULTI_TENANCY` and `DEMO_ENVIRONMENT` are `true`.
Multi-tenancy cannot run together with `DASH_CLOUD_MANAGED` or `DASH_CLOUD_GATEWAY`.

## Consequences

- A missed tenant filter cannot show the data of a different organization, because the query runs in one organization's database.
- Each organization adds approximately 90 collections and indexes. An Atlas M10 cluster holds approximately 50 organizations.
- One session can reach each organization of that person. A script flaw in the content of one organization can act in the others. A customer who needs browser separation needs a separate instance.
- Code execution in the server process reaches each organization.
- The settings and the data of an organization need backups from the same time.
- A single-organization install keeps its one database and its behavior.

## References

- [ADR 0014](0014-mcp-oauth.md)
- [ADR 0040](0040-cloud-control-plane.md)
- [ADR 0043](0043-cloud-instance-provisioning.md)
- [ADR 0047](0047-cloud-mcp-gateway.md)
