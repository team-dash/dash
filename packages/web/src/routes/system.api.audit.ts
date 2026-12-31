import { createFileRoute } from "@tanstack/react-router";
import { json } from "~/server/http";
import { readAudit } from "~/server/system/audit";
import { systemRead } from "~/server/system/http";

export const Route = createFileRoute("/system/api/audit")({
  server: { handlers: { GET: systemRead(async () => json({ entries: await readAudit() })) } },
});
