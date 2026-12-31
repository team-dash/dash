import { createMiddleware, createStart } from "@tanstack/react-start";
import { withRequestTenant } from "./server/tenancy/request.ts";

/** Each server request goes through this middleware. It gives the handler its organization. */
const tenant = createMiddleware({ type: "request" }).server(({ request, next }) =>
  withRequestTenant(request, () => next()),
);

export const startInstance = createStart(() => ({ requestMiddleware: [tenant] }));
