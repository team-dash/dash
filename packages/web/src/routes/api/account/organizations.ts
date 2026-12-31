import { createFileRoute } from "@tanstack/react-router";
import type { AccountOrganizations } from "@dash/core";
import { sessionAccount } from "~/server/auth";
import { bearerToken, error, json } from "~/server/http";
import { accountOrganizations } from "~/server/tenancy/accounts";

/** The signed-in person and their organizations. A browser session only: a token works in one organization. */
export const Route = createFileRoute("/api/account/organizations")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const account = bearerToken(request) ? undefined : await sessionAccount(request);
        if (!account) return error(401, "Authentication required", "unauthenticated");
        return json({
          account: { id: account._id, email: account.email, name: account.name, systemAdmin: account.systemAdmin === true },
          organizations: await accountOrganizations(account._id),
        } satisfies AccountOrganizations);
      },
    },
  },
});
