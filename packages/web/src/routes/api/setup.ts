import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { error } from "~/server/http";
import { signInResponse } from "~/server/sign-in";
import { systemArea } from "~/server/system/http";
import { createFirstSystemAdmin } from "~/server/system/setup";

const name = (label: string) => z.string({ error: `Enter your ${label}` }).trim().min(1, `Enter your ${label}`).max(39);

const bodySchema = z
  .object({
    token: z.string({ error: "Enter the setup token" }).min(1, "Enter the setup token").max(500),
    firstName: name("first name"),
    lastName: name("last name"),
    email: z.string({ error: "Enter a valid email address" }).trim().toLowerCase().email("Enter a valid email address"),
    password: z
      .string({ error: "Enter a password" })
      .min(8, "Use a password with 8 characters or more")
      .max(200),
  })
  .transform(({ firstName, lastName, ...rest }) => ({ ...rest, name: `${firstName} ${lastName}` }));

/** Create the first System Admin. The setup page and a script use this route. */
export const Route = createFileRoute("/api/setup")({
  server: {
    handlers: {
      POST: systemArea(async ({ request }) => {
        const body = bodySchema.safeParse(await request.json().catch(() => ({})));
        if (!body.success) return error(400, body.error.issues[0]?.message ?? "Invalid request", "invalid_body");
        const account = await createFirstSystemAdmin(request, body.data);
        const user = { id: account._id, email: account.email, name: account.name };
        return signInResponse(user, { status: 201 });
      }),
    },
  },
});
