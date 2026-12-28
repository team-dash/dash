# ADR 0047: Cloud MCP gateway

## Status

Accepted for the Phase 3 code in this change.
This ADR does not approve a marketplace submission.
This ADR does not approve a new host.
This ADR does not approve new spend.

## Context

[ADR 0041](0041-cloud-mcp-gateway.md) proposes one central MCP gateway.
[ADR 0043](0043-cloud-instance-provisioning.md) keeps each customer instance on its own container.
The instance host is a slug under `DASH_CLOUD_BASE_DOMAIN`.
Dash Cloud uses Cloudflare Containers only.

Phase 1 and Phase 2 are in this repository.
The Cloud instance switch stays off by default.
The current public hosts are `demo.dash.io` and `dev.dash.io`.
This repository has no `mcp.dash.io` Worker.
Cooper has not approved that host.

Instance OAuth from [ADR 0014](0014-mcp-oauth.md) is not the gateway issuer.
A Cloud access token must not enter a tenant container.

## Options

1. Create `mcp.dash.io` and put the gateway on that host.
2. Serve the gateway on the current Cloud site.
   Keep the instance MCP URL for a direct client.

## Decision

Use option 2.

The gateway MCP URL is `/api/cloud/gateway/mcp/` on the Cloud site.
The authorization server lives on the same origin.
Discovery metadata uses the current site origin.
This change does not add DNS, a host, or a domain.

Both `DASH_CLOUD_INSTANCES` and `DASH_CLOUD_GATEWAY` must be `true`.
The Wrangler files do not set either switch.
`DASH_CLOUD_GATEWAY_SECRET` is a Worker secret.
The secret must have 32 or more characters.

The gateway is an OAuth 2.1 authorization server.
It publishes protected resource metadata and authorization server metadata.
It supports dynamic client registration.
It requires PKCE with S256.
It requires `state`.
It requires the `resource` value of the gateway MCP URL.
It requires `redirect_uri` on the token request.
It supports token refresh and token revoke.
Refresh rechecks Cloud ownership and workspace membership.
It does not support Client ID Metadata Documents.
Dynamic client registration is enough for the current MCP authorization spec.

On connect, the user signs in to Dash Cloud.
The user selects one instance and one workspace of the owner organization.
The user reviews these scopes:

- `dashboard:read`
- `data:query`
- `dashboard:write`
- `dataset:export`

The grant stores the immutable account, organization, instance, and workspace IDs.
A second instance or workspace needs a second grant.
A tool argument cannot select a different tenant.

Each MCP call rechecks Cloud ownership and instance workspace membership.
The gateway then issues a short-lived internal credential.
The credential prefix is `dash_gw_`.
The credential lasts 60 seconds.
The credential names one instance ID.
The gateway never forwards the external bearer token.

`tools/list`, `initialize`, `ping`, `get_connected_profile`, and `get_instance_status` use stored metadata.
Those calls do not wake customer compute.
A `tools/call` of an instance tool wakes the target instance and proxies the MCP request.
A resource call needs `dashboard:read`.
A prompt call needs `data:query`.
The gateway does not forward an unknown method.

The gateway applies a rate limit and writes an audit row.
The audit row does not store a token.

## Consequences

- A ChatGPT, Claude, or other MCP client can connect to the Cloud site URL when the switches are on.
- A public plugin listing still needs Cooper.
- Production still needs wildcard DNS for instance hosts.
- Production still needs the gateway secret on the site Worker and the app Worker.
- Direct instance MCP URLs stay available.
- Billing stays out of this change.

## References

- [ADR 0014](0014-mcp-oauth.md)
- [ADR 0041](0041-cloud-mcp-gateway.md)
- [ADR 0043](0043-cloud-instance-provisioning.md)
- [ADR 0046](0046-cloud-instance-operations.md)
