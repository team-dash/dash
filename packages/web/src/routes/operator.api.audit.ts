import { createFileRoute } from "@tanstack/react-router";
import { json } from "~/server/http";
import { readAudit } from "~/server/operator/audit";
import { operatorRead } from "~/server/operator/http";

export const Route = createFileRoute("/operator/api/audit")({
  server: { handlers: { GET: operatorRead(async () => json({ entries: await readAudit() })) } },
});
