/** Stable Cloud MCP error codes. */
export const CLOUD_MCP_ERROR_CODES = [
  "not_found",
  "unauthorized",
  "invalid_request",
  "invalid_name",
  "invalid_slug",
  "hostname_taken",
  "instance_limit",
  "invalid_state",
  "confirm_mismatch",
  "unhealthy",
  "grace_period",
  "backup_failed",
  "integrity_failed",
  "restore_failed",
  "operation_failed",
  "contact_required",
] as const;

export type CloudMcpTool = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
    additionalProperties: false;
  };
};

const instanceId = {
  type: "string",
  description: "Immutable id of an instance in the caller organization.",
};

/** Vendor-neutral Cloud instance tools. */
export const CLOUD_MCP_TOOLS: CloudMcpTool[] = [
  {
    name: "list_cloud_instances",
    description: "List instances of the caller organization.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_cloud_instance",
    description: "Read one instance of the caller organization.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "create_cloud_instance",
    description: "Self-serve create is closed. Contact the team to get an instance.",
    inputSchema: {
      type: "object",
      properties: {
        displayName: { type: "string", description: "Display name of the instance." },
        slug: { type: "string", description: "Slug under the configured base domain." },
      },
      required: ["displayName", "slug"],
      additionalProperties: false,
    },
  },
  {
    name: "stop_cloud_instance",
    description: "Stop or suspend one instance of the caller organization.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "resume_cloud_instance",
    description: "Resume one stopped instance of the caller organization.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_cloud_instance",
    description: "Soft-delete one instance after the caller types the hostname.",
    inputSchema: {
      type: "object",
      properties: {
        instanceId,
        confirmText: {
          type: "string",
          description: "The instance hostname. The value must match exactly.",
        },
      },
      required: ["instanceId", "confirmText"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_delete_cloud_instance",
    description: "Cancel a delete during the grace period.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "backup_cloud_instance",
    description: "Export one instance database and store the backup.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "restore_cloud_instance",
    description: "Restore a backup into the same instance or another instance of the organization.",
    inputSchema: {
      type: "object",
      properties: {
        backupId: { type: "string", description: "Id of a backup of the caller organization." },
        targetInstanceId: {
          type: "string",
          description: "Immutable id of the instance that receives the restore.",
        },
      },
      required: ["backupId", "targetInstanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "upgrade_cloud_instance",
    description: "Record a new app version, image, or size and apply it through the provider.",
    inputSchema: {
      type: "object",
      properties: {
        instanceId,
        appVersion: { type: "string", description: "App version to record." },
        image: { type: "string", description: "Image name to record." },
        size: { type: "string", description: "Size name: basic or standard-1." },
      },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "rollback_cloud_instance",
    description: "Restore the previous app version, image, and size.",
    inputSchema: {
      type: "object",
      properties: { instanceId },
      required: ["instanceId"],
      additionalProperties: false,
    },
  },
  {
    name: "list_cloud_audit",
    description: "List audit rows of the caller organization.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

export function cloudMcpTool(name: string): CloudMcpTool | undefined {
  return CLOUD_MCP_TOOLS.find((tool) => tool.name === name);
}
