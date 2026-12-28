# Cloud gateway for agents

This guide is vendor-neutral.
Any MCP client can use the gateway.
Dash does not call a model.

The gateway stays off unless `DASH_CLOUD_INSTANCES` and `DASH_CLOUD_GATEWAY` are both `true`.

## Connect

1. Read the MCP URL `/api/cloud/gateway/mcp/` on the Dash Cloud site.
2. Read the protected resource metadata.
3. Read the authorization server metadata.
4. Register the client if the client has no client id.
5. Open `/cloud/oauth/authorize/` with PKCE S256, `state`, `resource`, and `redirect_uri`.
6. Sign in to Dash Cloud.
7. Select one instance and one workspace.
8. Review the scopes.
9. Authorize the client.

The scopes are:

- `dashboard:read`
- `data:query`
- `dashboard:write`
- `dataset:export`

The grant stores the account, organization, instance, and workspace IDs.
A second instance needs a second grant.
A tool argument cannot open a second tenant.

## Call tools

Send `Authorization: Bearer <access token>`.
The access token lasts 1 hour.
Refresh the token before it expires.
Revoke the token at `/api/cloud/gateway/oauth/revoke/`.

The gateway answers these methods without a customer container:

- `initialize`
- `ping`
- `tools/list`
- `get_connected_profile`
- `get_instance_status`

The gateway forwards other instance tools after it checks the grant.
A resource call needs `dashboard:read`.
A prompt call needs `data:query`.
The instance receives a short-lived internal credential.
The instance does not receive the Cloud access token.

`get_connected_profile` returns a stable profile id for this grant.
Use that id to tell two connections apart.

## Direct instance URL

A client can still call `https://<slug>.<base-domain>/mcp`.
That URL uses the instance OAuth server.
Do not send a Cloud gateway token to an instance URL.
