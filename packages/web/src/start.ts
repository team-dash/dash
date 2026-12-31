import { createMiddleware, createStart } from "@tanstack/react-start";
import { newPageNonce, securePage } from "./server/page-security.ts";
import { withRequestTenant } from "./server/tenancy/request.ts";

/** Give each page its content security policy. The router writes the nonce on the scripts of Dash. */
const pageSecurity = createMiddleware({ type: "request" }).server(async ({ next }) => {
  const nonce = newPageNonce();
  const result = await next({ context: { nonce } });
  securePage(result.response, nonce);
  return result;
});

/** Each server request goes through this middleware. It gives the handler its organization. */
const tenant = createMiddleware({ type: "request" }).server(({ request, next }) =>
  withRequestTenant(request, () => next()),
);

export const startInstance = createStart(() => ({ requestMiddleware: [pageSecurity, tenant] }));
