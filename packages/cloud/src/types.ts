export type InstanceStatus =
  | "provisioning"
  | "active"
  | "failed"
  | "stopped"
  | "deleting"
  | "deleted";

export type ComputeSize = "basic" | "standard-1";

export type CloudInstance = {
  instanceId: string;
  organizationId: string;
  displayName: string;
  slug: string;
  hostname: string;
  hostnameReleasedAt: string | null;
  provider: "cloudflare-containers" | "memory";
  size: ComputeSize;
  image: string;
  appVersion: string;
  previousSize: ComputeSize | null;
  previousImage: string | null;
  previousAppVersion: string | null;
  databaseName: string;
  secretRef: string;
  desiredStatus: InstanceStatus;
  observedStatus: InstanceStatus;
  plan: "free" | "pro" | "business";
  upgradePolicy: "manual";
  ownerInviteHash: string | null;
  ownerInviteExpiresAt: string | null;
  ownerInviteUsedAt: string | null;
  lastActiveAt: string | null;
  deletedAt: string | null;
  deleteAfter: string | null;
  deleteClaimedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ProvisionRun = {
  runId: string;
  organizationId: string;
  hostname: string;
  instanceId: string;
  status: "running" | "succeeded" | "failed";
  completedSteps: string[];
  ownerInviteHash: string | null;
  ownerInviteExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CloudAuditAction =
  | "list"
  | "get"
  | "create"
  | "stop"
  | "resume"
  | "delete"
  | "cancel_delete"
  | "finalize_delete"
  | "backup"
  | "restore"
  | "upgrade"
  | "rollback"
  | "issue_token"
  | "revoke_token";

export type CloudAuditRecord = {
  auditId: string;
  organizationId: string;
  actorId: string;
  instanceId: string | null;
  action: CloudAuditAction;
  ok: boolean;
  code: string | null;
  createdAt: string;
};

export type CloudBackupRecord = {
  backupId: string;
  organizationId: string;
  instanceId: string;
  storageKey: string;
  payloadSha256: string;
  createdAt: string;
};

export type CloudOpFailure = {
  ok: false;
  code: string;
  message: string;
};

export type CloudOpSuccess<T> = {
  ok: true;
} & T;

export type CloudOpResult<T> = CloudOpSuccess<T> | CloudOpFailure;
