import { createFileRoute } from "@tanstack/react-router";
import { sessionAccount } from "~/server/auth";
import { json } from "~/server/http";
import { systemArea } from "~/server/system/http";

/** The API of the system area is below `/system`, so one access rule of a proxy covers all of it. */
export const Route = createFileRoute("/system/api/session")({
  server: {
    handlers: {
      GET: systemArea(async ({ request }) => {
        const account = await sessionAccount(request);
        return json({
          account: account ? { email: account.email, name: account.name, systemAdmin: account.systemAdmin === true } : null,
        });
      }),
    },
  },
});
