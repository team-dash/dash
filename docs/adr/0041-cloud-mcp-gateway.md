# ADR 0041: ChatGPT plugin and central MCP gateway

## Status

Proposed. This ADR does not approve a marketplace submission.
This ADR does not approve new spend.
Cooper must approve a public submission and any new paid service.

Date of the official document check: December 28, 2026.

## Context

The architecture plan registers one public MCP endpoint, `https://mcp.dash.io/mcp`.
Each instance keeps a direct MCP URL, for example `https://hyphen.dash.io/mcp`.

The plan asks to check:

- OAuth requirements
- more than one connected profile
- account selection
- app review and submission rules
- endpoint-template eligibility

The plan also asks for a fallback instance selector.

The public docs at `https://developers.openai.com/apps-sdk/` now open the plugin documentation.
This ADR uses the current plugin pages.

Dash already has OAuth for MCP.
See [ADR 0014](0014-mcp-oauth.md).
Dash is its own authorization server.
`/mcp` returns 401 with protected-resource metadata.
Dash supports dynamic client registration and PKCE S256.
Dash does not support Client ID Metadata Documents.
Dash does not support token revocation (RFC 7009).

The current MCP URL is the instance origin plus `/mcp`.
`demo.dash.io` is the current public app host.
This repository has no `mcp.dash.io` Worker.

## Options

1. Publish one plugin with one central gateway at `mcp.dash.io`.
2. Publish one plugin template, so each customer enters an instance URL.
3. Ask each customer to add a custom MCP connection for one instance.
4. Use the central gateway, and add a gateway-side instance selector if ChatGPT cannot keep more than one profile.

## Decision

Proposed:

- Use one public plugin with the central gateway at `https://mcp.dash.io/mcp`.
- Keep the direct instance MCP URL for other clients and for self-host.
- Bind each grant to immutable organization, instance, and workspace IDs.
- Recheck membership and permissions on each tool call.
- Do not forward an external bearer token to a tenant container.
- Issue a scoped internal credential for the target instance.
- Add an authenticated profile tool with a stable opaque ID.
- Keep a gateway-side instance selector as the fallback.
  The selector must require an explicit resource choice.
  The selector must not read a second tenant in silence.

Needs Cooper's approval:

- A public plugin submission.
- Creation of the `mcp.dash.io` host.
- Any OpenAI organization verification step.

Do not make plugin templates a launch dependency.
OpenAI supports plugin templates only for trusted developers with an established relationship.

## Findings

### Name of the product surface

The plan cites the Apps SDK.
On December 28, 2026, that URL opens plugin documentation for ChatGPT and Codex.
The submission portal is the plugin submission portal.

This finding changes the plan wording.
The work is a ChatGPT plugin with a remote MCP server.

### OAuth requirements

A protected MCP server must follow the MCP authorization spec.

The server must host protected resource metadata.
The authorization server must publish OAuth metadata.
The client must send the `resource` value through the OAuth flow.
The OpenAI host can use CIMD, dynamic client registration, or a predefined client.
OAuth endpoints must use HTTPS.

A public submission cannot use an API key or a fixed bearer token.
A public submission cannot set custom server headers.

For a fixed MCP URL, the plugin ZIP must list the OAuth endpoints and the client mode.
Discovery metadata does not replace that ZIP step.

Dash already implements the main OAuth pieces for one instance.
A central gateway needs its own issuer, metadata, and consent pages.
The gateway must not reuse an instance token as the ChatGPT token.

CIMD is optional if the gateway supports dynamic client registration or a predefined client.
RFC 7009 revocation is still absent in Dash.
The gateway must support revoke and refresh.

### More than one connected profile

The official authentication page says that a user can connect more than one account to the same plugin.
The user adds an account from the plugin settings page.
Each tool call uses the credentials of the selected connection.

The model can select the relevant account or accounts from the user request.
The docs do not describe a separate Dash instance object.
A Dash profile must therefore be one authorized instance and workspace pair, or one Cloud account that the gateway then maps.

OpenAI recommends an authenticated profile tool.
The tool returns one opaque ID for the current credentials.
The same profile keeps the same ID after refresh and reconnect.
A different profile has a different ID.

Without a profile tool, a user can still connect more than one account.
Labels and duplicate detection can be less reliable.

The docs say that all connected accounts are available to the model.
A cross-instance comparison can use separate authorized calls.
The gateway must still check that each call uses the grant of that connection.
The gateway must not accept an instance ID from the model as proof of access.

This finding confirms the plan preference for independent profiles.
A live ChatGPT test is still necessary before launch.
This spike did not run that test.

### Account selection

The user selects the connection in ChatGPT.
The consent page of Dash Cloud must still let the user select organization, instance, and workspace.
The grant stores those immutable IDs.

If ChatGPT profile support is not enough for Dash, the fallback is a gateway selector.
The selector lists only instances that the Cloud session can access.
The user picks one instance and one workspace.
The gateway then binds the grant to those IDs.

### Review and submission rules

A public plugin needs identity verification for the publisher name.
The submitter needs `api.apps.write`.

The MCP server must use a public domain.
A local or test endpoint is not valid for review.

The review team needs a test account that works without MFA, email codes, or a magic link.
Cloud password sign-in can meet that rule when the account has no MFA.
A Cloud magic link or an email code does not meet that rule.
See [ADR 0026](0026-passwordless-sign-in.md).
The review account must use a sign-in method that the review team can complete.

The submission needs positive test cases, negative test cases, a video, and release notes.
The official submission page asks for five positive cases and three negative cases.

A project with EU data residency cannot submit a plugin with an MCP server.
The OpenAI project must use global data residency.

Private or workspace-only use can use a custom MCP connection.
That path is not a public directory listing.

### Endpoint-template eligibility

The current name is plugin template.
A plugin template lets each customer enter an MCP URL.
The package declares URL templates with `{placeholders}`.

OpenAI supports plugin templates only for trusted developers with an established relationship.
This spike cannot confirm that Dash has that relationship.

The plan is correct to treat templates as exploratory.
Templates are not a launch dependency.

A wildcard template such as `https://{instance}.dash.io/mcp` would still need that eligibility.
The central gateway avoids that dependency.

### Central gateway design

Proposed request path:

1. ChatGPT calls `https://mcp.dash.io/mcp`.
2. The gateway validates the OAuth token.
3. The gateway loads the grant and the immutable resource IDs.
4. The gateway checks current membership and scopes.
5. The gateway wakes the target instance if the instance sleeps.
6. The gateway calls the instance with a scoped internal credential.
7. The gateway returns the MCP result, with stream and cancel behavior.

The gateway owns discovery, token checks, rate limits, route, and audit logs.
The gateway can cache tool metadata that does not need customer data.
A metadata read must not wake a customer container when the cache is safe.

Direct instance URLs stay available.
Those URLs keep the current instance OAuth server.

## Consequences

- Phase 3 must add a Cloud authorization server.
  Instance OAuth from ADR 0014 is not the ChatGPT issuer for the central plugin.
- The gateway must add token revoke.
- The consent page must select organization, instance, and workspace.
- The profile ID must stay stable when the display name changes.
- A marketplace review account must not depend on a magic link.
- Plugin templates stay out of the launch path unless OpenAI grants eligibility.
- This spike does not submit a plugin and does not create `mcp.dash.io`.

## Sources

Checked on December 28, 2026.

- https://developers.openai.com/apps-sdk/
- https://developers.openai.com/plugins/build/auth
- https://developers.openai.com/plugins/deploy/submission
- https://developers.openai.com/plugins/deploy/app-review
- https://developers.openai.com/plugins/build/plugins
- https://developers.openai.com/plugins/build/app-quickstart
