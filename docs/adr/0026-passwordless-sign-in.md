# ADR 0026: Passwordless sign-in for Dash Cloud

## Status

Accepted.

## Context

Dash Cloud accounts live in the website (`@dash/site`). Sign-in checks a password. A session is a hash in MongoDB. See [ADR 0012](0012-dash-cloud-accounts.md).

The website does not use Better Auth. The app on `demo.dash.io` has a separate sign-in. That sign-in also does not use Better Auth. Neither host has social sign-in.

The owner wants a sign-in link and a code by email. Resend sends the mail. Better Auth supplies the `magicLink` plugin and the `emailOTP` plugin.

A move of every account and every session onto Better Auth is a large change. Passwords, organizations, and the session cookie would move. This change does not do that.

## Decision

- Password sign-in stays. The cookie stays `dash_cloud_session`.
- Set `AUTH_PASSWORDLESS` to `true` to show the new sign-in. The default is off.
- Better Auth checks the link and the code. It uses the MongoDB adapter on the Dash Cloud database.
- The collections are `auth_user`, `auth_session`, `auth_account`, and `auth_verification`. They are not the Dash Cloud account or session.
- A person with an account can ask for one email. The email has a link and a code. Each one expires in 5 minutes.
- A person with no account sees the same message. Dash sends no mail.
- A valid link or a valid code creates a Dash Cloud session. Dash then deletes the Better Auth session.
- Read `RESEND_API_KEY`, `AUTH_EMAIL_FROM`, and `BETTER_AUTH_SECRET` at send time. A missing value does not stop process start.
- The link plugin allows 5 requests in 60 seconds. The code plugin allows 3 requests in 60 seconds. A code allows 3 tries.
- Dash also allows 5 emails to one address in 15 minutes. That count is in `passwordless_send`.
- The database stores a hash of the link token and a hash of the code.

## Consequences

- No manual migration. The first sign-in creates the Better Auth collections. `getDb` creates the `passwordless_send` index.
- Set the four secrets on the `dash-site-development` Worker. The app Worker does not use them.
- The owner needs a Resend account, an API key, and a verified domain before the flag can stay on.
- A full Better Auth account store is still a later change.
