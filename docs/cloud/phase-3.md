# Dash Cloud Phase 3

This note records what Phase 3 ships and what production still needs.
The gateway stays off unless `DASH_CLOUD_INSTANCES` and `DASH_CLOUD_GATEWAY` are both `true`.
The Wrangler files do not set either switch.

See [ADR 0047](../adr/0047-cloud-mcp-gateway.md).

## What this change ships

- A central MCP gateway at `/api/cloud/gateway/mcp/` on the Cloud site.
- An OAuth 2.1 authorization server for that gateway.
- Consent that binds one grant to one instance and one workspace.
- Separate grants for more than one instance.
- A short-lived internal credential for each instance call.
- Rate limits and audit rows in the gateway.

## What this change does not do

- It does not submit a ChatGPT plugin.
- It does not create `mcp.dash.io`.
- It does not add DNS, a host, or a domain.
- It does not add a paid service or an account.
- It does not add billing.

## Production needs

These items need Cooper before production use:

1. Keep the Phase 2 production needs.
   Raise `max_instances`.
   Add a wildcard route for hosts under the base domain.
2. Set `DASH_CLOUD_GATEWAY` on the site Worker and the app Worker.
   Do not put that value in a Wrangler file until Cooper asks.
3. Set `DASH_CLOUD_GATEWAY_SECRET` as a Worker secret on both Workers.
   Use 32 or more characters.
   Do not put the secret in a Wrangler file.
4. Confirm that the site container can call each instance host.
   The current deploy still needs wildcard DNS.
5. Approve a public MCP host only if a later change needs one.
   This change uses the current Cloud site origin.
6. Set `DASH_PUBLIC_URL` to the public Cloud site origin.
7. Treat `x-forwarded-for` as trusted only behind the Cloud proxy.

## Remaining limits

- The site process records a wake. The Worker wakes the instance on the next request.
- Password sign-in returns to the consent page.
- Sign-up and passwordless email links still open `/account/`.
- One gateway secret is shared. Isolation uses the instance id in the credential.
- Client ID Metadata Documents are not supported. Dynamic client registration is supported.
- Custom app redirect schemes stay allowed, as on the instance OAuth server.

## Local switches

| Name | Default | Meaning |
| --- | --- | --- |
| `DASH_CLOUD_GATEWAY` | off | Turns the gateway on only when the value is `true`. |
| `DASH_CLOUD_GATEWAY_SECRET` | unset | HMAC secret for the internal credential. |
| `DASH_CLOUD_INSTANCE_ID` | unset | Optional instance id inside a customer container. |
