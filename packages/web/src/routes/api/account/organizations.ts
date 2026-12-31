import { createFileRoute } from "@tanstack/react-router";
import type { AccountOrganizations } from "@dash/core";
import { sessionAccount } from "~/server/auth";
import { multiTenancyEnabled } from "~/server/env";
import { isResponse, requireUser } from "~/server/guard";
import { bearerToken, error, json } from "~/server/http";
import { accountOrganizations } from "~/server/tenancy/accounts";

/** The signed-in person and their organizations. A browser session only: a token works in one organization. */
export const Route = createFileRoute("/api/account/organizations")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        if (!multiTenancyEnabled()) {
          const auth = await requireUser(request, "read");
          if (isResponse(auth)) return auth;
          const { id, email, name } = auth.user;
          return json({ multiTenant: false, account: { id, email, name }, organizations: [] } satisfies AccountOrganizations);
        }
        const account = bearerToken(request) ? undefined : await sessionAccount(request);
        if (!account) return error(401, "Authentication required", "unauthenticated");
        return json({
          multiTenant: true,
          account: { id: account._id, email: account.email, name: account.name },
          organizations: await accountOrganizations(account._id),
        } satisfies AccountOrganizations);
      },
    },
  },
});
