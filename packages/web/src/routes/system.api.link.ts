import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { clientAddress } from "~/server/client-address";
import { error } from "~/server/http";
import { takeAttempt } from "~/server/limits";
import { signInResponse } from "~/server/sign-in";
import { claimSystemAdminLink } from "~/server/system/admins";
import { systemArea } from "~/server/system/http";

const bodySchema = z.object({
  token: z.string().min(16).max(200),
  email: z.string().trim().toLowerCase().email("Enter a valid email address"),
  name: z.string().trim().min(1, "Enter your name").max(80),
  password: z.string().min(8, "Use a password with 8 characters or more").max(200),
});

export const Route = createFileRoute("/system/api/link")({
  server: {
    handlers: {
      POST: systemArea(async ({ request }) => {
        if (!(await takeAttempt(`system-link:${clientAddress(request)}`, 20, 60 * 60 * 1000))) {
          return error(429, "Too many attempts. Try again in 1 hour.", "too_many_attempts");
        }
        const body = bodySchema.safeParse(await request.json().catch(() => undefined));
        if (!body.success) return error(400, body.error.issues[0]?.message ?? "Invalid request", "invalid_body");
        const { _id: id } = await claimSystemAdminLink(request, body.data);
        return signInResponse({ id }, { status: 201 });
      }),
    },
  },
});
