import { type CloudInstance, type GatewayMembership, instanceForOrganization } from "@dash/cloud";
import { MongoClient } from "mongodb";
import { findAccount } from "./accounts";
import { MongoInstanceRegistry } from "./cloud-registry";
import { cloudMongoUri } from "./env";

type UserDoc = {
  _id: string;
  email: string;
  role?: string;
  accountState?: string;
};

type WorkspaceDoc = {
  _id: string;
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

async function findInstanceUser(
  database: ReturnType<MongoClient["db"]>,
  email: string,
): Promise<UserDoc | null> {
  return database.collection<UserDoc>("users").findOne({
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
      .collection<{ _id: string; instanceId: string }>("settings")
      .updateOne(
        { _id: "cloud_instance" },
        { $set: { instanceId: instance.instanceId } },
        { upsert: true },
      );
    return await work(client);
  } finally {
    await client.close();
  }
}

function workspaceRole(row: WorkspaceDoc, user: UserDoc): string | undefined {
  const canManage = row.kind === "personal" ? row.ownerId === user._id : user.role === "admin";
  if (canManage) return "owner";
  return row.members.find((member) => member.userId === user._id)?.role;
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
      if (!user || user.accountState === "pending") return undefined;
      const workspace = await database.collection<WorkspaceDoc>("workspaces").findOne({
        _id: workspaceId,
      });
      if (!workspace) return undefined;
      const role = workspaceRole(workspace, user);
      return role ? { userId: user._id, role } : undefined;
    });
  }

  async listWorkspaces(
    instance: CloudInstance,
    email: string,
  ): Promise<Array<{ workspaceId: string; name: string; role: string }>> {
    return withInstanceDb(instance, async (client) => {
      const database = client.db(instance.databaseName);
      const user = await findInstanceUser(database, email);
      if (!user || user.accountState === "pending") return [];
      const rows = await database
        .collection<WorkspaceDoc>("workspaces")
        .find({
          $or: [
            { ownerId: user._id },
            { "members.userId": user._id },
            ...(user.role === "admin" ? [{ kind: "shared" as const }] : []),
          ],
        })
        .toArray();
      return rows.flatMap((row) => {
        const role = workspaceRole(row, user);
        return role ? [{ workspaceId: row._id, name: row.name, role }] : [];
      });
    });
  }
}
