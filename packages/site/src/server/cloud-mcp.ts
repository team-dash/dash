import { CLOUD_MCP_TOOLS, cloudMcpTool } from "@dash/cloud";
import {
  backupInstanceOp,
  cancelDeleteInstanceOp,
  createInstanceOp,
  deleteInstanceOp,
  getInstanceOp,
  listAuditOp,
  listInstancesOp,
  restoreInstanceOp,
  resumeInstanceOp,
  rollbackInstanceOp,
  stopInstanceOp,
  upgradeInstanceOp,
} from "./cloud-instances";

type JsonRpc = {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
};

function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function toolReply(result: { ok: boolean; code?: string; message?: string }) {
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
    ...(result.ok ? {} : { isError: true }),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(args: Record<string, unknown>, key: string): string | undefined {
  return typeof args[key] === "string" ? args[key] : undefined;
}

async function callTool(
  organizationId: string,
  actorId: string,
  name: string,
  args: Record<string, unknown>,
) {
  if (name === "list_cloud_instances") return listInstancesOp(organizationId, actorId);
  if (name === "list_cloud_audit") return listAuditOp(organizationId, actorId);
  if (name === "get_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return getInstanceOp(organizationId, actorId, instanceId);
  }
  if (name === "create_cloud_instance") {
    const displayName = requiredString(args, "displayName");
    const slug = requiredString(args, "slug");
    if (!displayName || !slug) {
      return { ok: false, code: "invalid_request", message: "displayName and slug are required." };
    }
    return createInstanceOp(organizationId, actorId, { displayName, slug });
  }
  if (name === "stop_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return stopInstanceOp(organizationId, actorId, instanceId);
  }
  if (name === "resume_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return resumeInstanceOp(organizationId, actorId, instanceId);
  }
  if (name === "delete_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    const confirmText = requiredString(args, "confirmText");
    if (!instanceId || confirmText === undefined) {
      return {
        ok: false,
        code: "invalid_request",
        message: "instanceId and confirmText are required.",
      };
    }
    return deleteInstanceOp(organizationId, actorId, instanceId, confirmText);
  }
  if (name === "cancel_delete_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return cancelDeleteInstanceOp(organizationId, actorId, instanceId);
  }
  if (name === "backup_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return backupInstanceOp(organizationId, actorId, instanceId);
  }
  if (name === "restore_cloud_instance") {
    const backupId = requiredString(args, "backupId");
    const targetInstanceId = requiredString(args, "targetInstanceId");
    if (!backupId || !targetInstanceId) {
      return {
        ok: false,
        code: "invalid_request",
        message: "backupId and targetInstanceId are required.",
      };
    }
    return restoreInstanceOp(organizationId, actorId, backupId, targetInstanceId);
  }
  if (name === "upgrade_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return upgradeInstanceOp(organizationId, actorId, instanceId, {
      appVersion: requiredString(args, "appVersion"),
      image: requiredString(args, "image"),
      size: requiredString(args, "size"),
    });
  }
  if (name === "rollback_cloud_instance") {
    const instanceId = requiredString(args, "instanceId");
    if (!instanceId)
      return { ok: false, code: "invalid_request", message: "instanceId is required." };
    return rollbackInstanceOp(organizationId, actorId, instanceId);
  }
  return { ok: false, code: "not_found", message: "Not found." };
}

/** Handle one Cloud MCP JSON-RPC request for a signed-in owner. */
export async function handleCloudMcp(
  body: unknown,
  organizationId: string,
  actorId: string,
): Promise<unknown> {
  const message = asRecord(body) as JsonRpc;
  const method = typeof message.method === "string" ? message.method : "";
  if (method === "initialize") {
    return rpcResult(message.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "dash-cloud", version: "0.0.0" },
    });
  }
  if (method === "notifications/initialized" || method === "ping") {
    return method === "ping" ? rpcResult(message.id, {}) : null;
  }
  if (method === "tools/list") {
    return rpcResult(message.id, {
      tools: CLOUD_MCP_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    });
  }
  if (method === "tools/call") {
    const params = asRecord(message.params);
    const name = typeof params.name === "string" ? params.name : "";
    if (!cloudMcpTool(name)) {
      return rpcResult(
        message.id,
        toolReply({ ok: false, code: "not_found", message: "Not found." }),
      );
    }
    const result = await callTool(organizationId, actorId, name, asRecord(params.arguments));
    return rpcResult(message.id, toolReply(result));
  }
  return rpcError(message.id, -32601, "Method not found.");
}
