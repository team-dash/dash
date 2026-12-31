# ADR 0049: One database for all organizations

## Status

Accepted. This ADR replaces a part of [ADR 0048](0048-multi-tenancy.md).

## Context

ADR 0048 gave each organization two databases.
Each organization then added approximately 90 collections and indexes, and one cluster could hold approximately 50 organizations.
The MongoDB user needed access to databases that did not exist yet.
An operator had to keep the two databases of an organization in agreement.
The mode variable, the second database address, and the move of an existing install added settings and code.

No production server uses this design yet, so the change needs no upgrade path.

## Decision

### One database

Dash has one MongoDB database, and `MONGODB_URI` names it.
It holds the accounts, the organizations, their settings, data sources, dashboards, and datasets.
Dash is always multi-tenant. There is no variable for one organization.

### The organization layer

ADR 0048 rejected one database because one missed filter could show the data of a different customer.
This design keeps the filter out of the services:

- Only `db.ts` can open the database. A test makes sure of this.
- A service gets a collection from `organizationCollection()`. That function reads the organization from the context of the request or the job.
- With no organization in the context, the function throws. There is no default organization.
- The layer adds the organization to each filter, each new document, and each upsert.
- A filter, an update, or a document that names the organization is an error.
- The layer has a list of permitted operations. All others are errors, for example `$expr`, `$where`, `$lookup`, an update pipeline, and a replacement.

A stored `_id` starts with the organization id. Two organizations can thus use the same id, and a known id opens no document of a different organization.
A service does not see this prefix.

Each index of these collections starts with the organization, except the TTL indexes and the indexes for the functions in `db.ts` below.
A unique index thus gives no information about a different organization.

Only `db.ts` has functions that work on more than one organization:

- One lists the memberships of one account.
- One lists the ids of the admins of each organization, for the system area.
- Two give the time of the next schedule and the next job.
- One removes all data of a deleted organization.

### The platform collections

Accounts, sessions, email links, OAuth clients, the organization registry, and the records of the system area belong to no organization.
`platformCollection()` opens them. A collection is in one of the two lists, and never in both.

### Encryption

Each organization keeps its own data key, as in ADR 0048.
A fault in the layer thus shows no connection password of a different organization.

### The start on an existing database

Dash writes the number of the layout in the database at the first start.
A database with Dash collections and no such record is from an earlier version. Dash does not start on it and does not change it.

### Managed instances

An instance of Dash Cloud holds one organization in the same layout.
Its owner invite makes that organization and the first admin.
The invite works until a person confirms the email address, so a wrong address or a stopped claim does not lock the instance.

A gateway credential names no organization. Dash and the gateway accept it only while the instance has exactly one, and a suspended one also counts.
A System Admin can delete that organization and create a new one. The instance then has two organizations, and Dash refuses the credential.
After 30 days, Dash removes the data of the deleted one. The old grant then applies to the new one, for the same person only.

### Work without a request

The timers must not open each organization to look for work.
Two functions in `db.ts` read the time of the next schedule and the next job for all organizations.
Each of them returns only ids and times. Dash then opens the organizations that have work.

### Old records

A finished refresh job stays for 14 days, a history record for 90 days, and an audit record for 365 days.
A session stays for 30 days. TTL indexes delete these records.
The removal of an organization also deletes the accounts of the people who are in no other organization.

### A new secret

`DASH_SECRET` protects the data key of each organization, and it signs the links for System Admins.
`pnpm org change-secret` protects the same data keys with a new secret, so the saved connections stay correct.

### Datasets

A later change lets an organization select one of its own data connections for the rows of its datasets.

## Consequences

- One backup holds a consistent state of all organizations. To restore one organization, a person must copy its documents.
- The separation of organizations depends on one file of code, and not on the database server. A fault in that file is a fault for all organizations.
- A new operation must first get a safe form in the layer and a test.
- A large organization uses the same collections as the others. The limits for each organization reduce this effect.
- The number of organizations has no effect on the number of collections.
- A customer who needs a separate database needs a separate instance.

## References

- [ADR 0043](0043-cloud-instance-provisioning.md)
- [ADR 0047](0047-cloud-mcp-gateway.md)
- [ADR 0048](0048-multi-tenancy.md)
