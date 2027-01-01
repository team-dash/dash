import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error, json } from "~/server/http";
import { systemArea } from "~/server/system/http";
import { assertSetupToken } from "~/server/system/setup";

const bodySchema = z.object({ token: z.string().min(1).max(500) });

/** Check the setup token before the page asks for the account. */
export const Route = createFileRoute("/api/setup/token")({
  server: {
    handlers: {
      POST: systemArea(async ({ request }) => {
        const body = bodySchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return error(400, "Enter the setup token", "invalid_body");
        await assertSetupToken(request, body.data.token);
        return json({ ok: true });
      }),
    },
  },
});
