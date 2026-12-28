export type InstanceStatus = "provisioning" | "active" | "failed" | "stopped";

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
  databaseName: string;
  secretRef: string;
  desiredStatus: InstanceStatus;
  observedStatus: InstanceStatus;
  plan: "free" | "pro" | "business";
  upgradePolicy: "manual";
  ownerInviteHash: string | null;
  ownerInviteExpiresAt: string | null;
  ownerInviteUsedAt: string | null;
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
