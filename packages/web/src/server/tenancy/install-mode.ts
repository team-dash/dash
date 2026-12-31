import type { Collection, Db } from "mongodb";

/** How the database in `MONGODB_URI` was last used. An install with no record holds one organization. */
interface InstallModeDoc {
  _id: "tenancy";
  mode: "multi" | "single";
}

export class InstallModeError extends Error {
  constructor() {
    super(
      "This install holds more than one organization, and DASH_MULTI_TENANCY is false. " +
        "Set DASH_MULTI_TENANCY=true, or run `pnpm org single` to return to one organization.",
    );
    this.name = "InstallModeError";
  }
}

function records(settings: Db): Collection<InstallModeDoc> {
  return settings.collection<InstallModeDoc>("settings");
}

export async function readInstallMode(settings: Db): Promise<InstallModeDoc["mode"] | undefined> {
  return (await records(settings).findOne({ _id: "tenancy" }))?.mode;
}

export async function writeInstallMode(settings: Db, mode: InstallModeDoc["mode"]): Promise<void> {
  await records(settings).updateOne({ _id: "tenancy" }, { $set: { mode } }, { upsert: true });
}

/**
 * Stop a single-organization start on a multi-tenant install. Without this
 * check, a new install would show the first-admin page to each visitor.
 */
export async function assertSingleInstall(settings: Db): Promise<void> {
  if ((await readInstallMode(settings)) === "multi") throw new InstallModeError();
}
