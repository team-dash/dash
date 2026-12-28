import { opResponse, requireCloudOwner } from "~/server/cloud-http";
import { cancelDeleteInstanceOp } from "~/server/cloud-instances";

export async function POST(
  request: Request,
  context: { params: Promise<{ instanceId: string }> },
): Promise<Response> {
  const auth = await requireCloudOwner(request);
  if (auth.error) return auth.error;
  const { instanceId } = await context.params;
  return opResponse(
    await cancelDeleteInstanceOp(
      auth.current.organization._id,
      auth.current.account._id,
      instanceId,
    ),
  );
}
