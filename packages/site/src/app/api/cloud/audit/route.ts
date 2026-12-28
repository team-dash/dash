import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { listAuditOp } from "~/server/cloud-instances";

export async function GET(request: Request): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  return opResponse(await listAuditOp(auth.current.organization._id, auth.current.account._id));
}
