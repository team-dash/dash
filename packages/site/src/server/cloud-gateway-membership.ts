import { type CloudInstance, type GatewayMembership, instanceForOrganization } from "@dash/cloud";
import { MongoClient } from "mongodb";
import { findAccount } from "./accounts";
import { MongoInstanceRegistry } from "./cloud-registry";
import { cloudMongoUri } from "./env";

/** A member of the organization on the instance. */
type UserDoc = {
  organizationId: string;
  accountId: string;
  email: string;
  role?: string;
  /** Set while an admin removes this member. The member then has no access. */
  removing?: string;
};

type WorkspaceDoc = {
  /** The id of the organization, a colon, and the id of the workspace. */
  _id: string;
  organizationId: string;
  name: string;
  kind: "personal" | "shared";
  ownerId: string | null;
  members: Array<{ userId: string; role: string }>;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A gateway credential names no organization, so the instance must have exactly one.
 * A suspended organization also counts. Dash has the same rule in `onlyOrganization`.
 */
async function findInstanceUser(
  database: ReturnType<MongoClient["db"]>,
  email: string,
): Promise<UserDoc | null> {
  const [organization, ...others] = await database
    .collection<{ _id: string; status: string }>("organizations")
    .find({ status: { $ne: "deleted" } })
    .limit(2)
    .toArray();
  if (organization?.status !== "active" || others.length > 0) return null;
  return database.collection<UserDoc>("users").findOne({
    organizationId: organization._id,
    email: { $regex: `^${escapeRegex(normalizeEmail(email))}$`, $options: "i" },
  });
}

async function withInstanceDb<T>(
  instance: CloudInstance,
  work: (client: MongoClient) => Promise<T>,
): Promise<T> {
  const client = new MongoClient(cloudMongoUri(), { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    await client
      .db(instance.databaseName)
      .collection<{ _id: string; instanceId: string }>("cloud_instance")
      .updateOne(
        { _id: "instance" },
        { $set: { instanceId: instance.instanceId } },
        { upsert: true },
      );
    return await work(client);
  } finally {
    await client.close();
  }
}

function workspaceRole(row: WorkspaceDoc, user: UserDoc): string | undefined {
  const canManage =
    row.kind === "personal" ? row.ownerId === user.accountId : user.role === "admin";
  if (canManage) return "owner";
  return row.members.find((member) => member.userId === user.accountId)?.role;
}

/** Recheck Cloud ownership and instance workspace membership. */
export class MongoGatewayMembership implements GatewayMembership {
  async accountStillOwner(accountId: string, organizationId: string): Promise<boolean> {
    const account = await findAccount(accountId);
    return Boolean(
      account && account.organization._id === organizationId && account.account.role === "owner",
    );
  }

  async accountEmail(accountId: string): Promise<string | undefined> {
    const account = await findAccount(accountId);
    return account?.account.email;
  }

  async instanceForOrg(
    organizationId: string,
    instanceId: string,
  ): Promise<CloudInstance | undefined> {
    return instanceForOrganization(new MongoInstanceRegistry(), organizationId, instanceId);
  }

  async workspaceAccess(
    instance: CloudInstance,
    email: string,
    workspaceId: string,
  ): Promise<{ userId: string; role: string } | undefined> {
    return withInstanceDb(instance, async (client) => {
      const database = client.db(instance.databaseName);
      const user = await findInstanceUser(database, email);
      if (!user || user.removing) return undefined;
      const workspace = await database.collection<WorkspaceDoc>("workspaces").findOne({
        _id: `${user.organizationId}:${workspaceId}`,
      });
      if (!workspace) return undefined;
      const role = workspaceRole(workspace, user);
      return role ? { userId: user.accountId, role } : undefined;
    });
  }

  async listWorkspaces(
    instance: CloudInstance,
    email: string,
  ): Promise<Array<{ workspaceId: string; name: string; role: string }>> {
    return withInstanceDb(instance, async (client) => {
      const database = client.db(instance.databaseName);
      const user = await findInstanceUser(database, email);
      if (!user || user.removing) return [];
      const rows = await database
        .collection<WorkspaceDoc>("workspaces")
        .find({
          organizationId: user.organizationId,
          $or: [
            { ownerId: user.accountId },
            { "members.userId": user.accountId },
            ...(user.role === "admin" ? [{ kind: "shared" as const }] : []),
          ],
        })
        .toArray();
      return rows.flatMap((row) => {
        const role = workspaceRole(row, user);
        return role
          ? [{ workspaceId: row._id.slice(user.organizationId.length + 1), name: row.name, role }]
          : [];
      });
    });
  }
}
