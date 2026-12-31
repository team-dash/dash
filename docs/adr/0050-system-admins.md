# ADR 0050: System Admins

## Status

Accepted. This ADR replaces the operators of [ADR 0048](0048-multi-tenancy.md).

## Context

ADR 0048 gave the person who runs the server a separate operator account at `/operator`.
That person then had two accounts and two passwords.
The name did not tell a reader what the role can do.

## Decision

### The role

System Admin is a role of a normal account. The role is on the account, and not on a member of an organization.
A System Admin manages all organizations, their limits, their private networks, and the accounts at `/system`.
Only a browser session can use the role. An API token or an agent never has it.
Dash reads the role on each request, so a removal has an effect at once.

### Access to data

The role alone opens no organization.
To see its data, a System Admin joins the organization and becomes one of its admins.
The admins of that organization see each join, each leave, and each invitation from the system area.
A System Admin cannot leave an organization that has no other admin.

### The first System Admin

`pnpm org system-admin` prints a one-time link. `DASH_SECRET` signs it, and Dash refuses the public example value.
The person enters the password of an account, or makes a new one. A link alone does not change an existing account.
The link works for 24 hours. The command can set a different time, up to 7 days.
After that, a System Admin gives the role to other people at `/system`.
Nobody can remove their own role or disable their own account there.

### Protection

- Each change needs the password again. Dash limits the attempts.
- Dash writes the audit line before the change. If that write fails, the change does not start.
- Dash accepts a change only from its own pages.

## Consequences

- One sign-in opens the app and the system area.
- The role now depends on the normal account. A person who controls the email of a System Admin can set a new password and get the role.
  Protect that mailbox with a second factor.
- A normal session lasts 30 days, and the operator session lasted 30 minutes. A stolen session can read the list of organizations, but it can change nothing without the password.
- A person who gets only `DASH_SECRET` can make a System Admin. A network rule in front of `/system*` reduces this risk and the two risks above.

## References

- [ADR 0048](0048-multi-tenancy.md)
- [ADR 0049](0049-one-database.md)
