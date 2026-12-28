"use client";

import { useMemo, useState } from "react";

export type PublicCloudInstance = {
  instanceId: string;
  displayName: string;
  slug: string;
  hostname: string;
  subdomain: string;
  observedStatus: string;
  size: string;
  appVersion: string;
  createdAt: string;
  lastActiveAt: string | null;
  deleteAfter: string | null;
};

type InstancesManagerProps = {
  initialInstances: PublicCloudInstance[];
};

function formatTime(value: string | null): string {
  if (!value) return "Never";
  return new Date(value).toLocaleString("en-US", { timeZone: "UTC" });
}

function instanceHref(hostname: string): string | undefined {
  if (!/^[a-z0-9.-]+$/.test(hostname)) return undefined;
  return `https://${hostname}`;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

/** Owner view of Cloud instances. Each action calls the Cloud API. */
export function InstancesManager({ initialInstances }: InstancesManagerProps) {
  const [instances, setInstances] = useState(initialInstances);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [slug, setSlug] = useState("");
  const [confirm, setConfirm] = useState<Record<string, string>>({});
  const [upgradeVersion, setUpgradeVersion] = useState<Record<string, string>>({});
  const [lastBackupId, setLastBackupId] = useState<string | null>(null);
  const [restoreBackupId, setRestoreBackupId] = useState("");
  const [restoreTarget, setRestoreTarget] = useState("");

  const activeCount = useMemo(
    () => instances.filter((row) => row.observedStatus !== "deleted").length,
    [instances],
  );

  async function refresh(): Promise<void> {
    const response = await fetch("/api/cloud/instances/");
    const body = await readJson(response);
    if (!response.ok || body.ok === false) {
      setError(typeof body.message === "string" ? body.message : "The list failed.");
      return;
    }
    setInstances((body.instances as PublicCloudInstance[]) ?? []);
  }

  async function run(path: string, init?: RequestInit): Promise<Record<string, unknown> | null> {
    setError(null);
    setNotice(null);
    const response = await fetch(path, init);
    const body = await readJson(response);
    if (!response.ok || body.ok === false) {
      setError(typeof body.message === "string" ? body.message : "The operation failed.");
      return null;
    }
    await refresh();
    return body;
  }

  return (
    <div className="flex flex-col gap-8">
      {error ? (
        <p role="alert" className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm">{notice}</p>
      ) : null}
      {invite ? (
        <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          Owner invite token: <code>{invite}</code>
        </p>
      ) : null}
      {token ? (
        <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          Agent token: <code>{token}</code>
        </p>
      ) : null}
      {lastBackupId ? (
        <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          Backup id: <code>{lastBackupId}</code>
        </p>
      ) : null}

      <section aria-labelledby="create-instance-title" className="card p-5 sm:p-6">
        <h2 id="create-instance-title" className="text-base font-semibold">
          Create an instance
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          This organization has {activeCount} live instances. Each instance gets its own subdomain.
        </p>
        <form
          className="mt-4 grid gap-3 sm:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const body = await run("/api/cloud/instances/", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ displayName, slug }),
            });
            if (body) {
              setDisplayName("");
              setSlug("");
              if (typeof body.ownerInviteToken === "string") {
                setInvite(body.ownerInviteToken);
              }
            }
          }}
        >
          <label className="text-sm">
            Name
            <input
              className="mt-1 w-full rounded-md border border-border px-3 py-2"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
            />
          </label>
          <label className="text-sm">
            Slug
            <input
              className="mt-1 w-full rounded-md border border-border px-3 py-2"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              required
            />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="btn btn-primary">
              Create instance
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="instance-list-title">
        <h2 id="instance-list-title" className="text-base font-semibold">
          Your instances
        </h2>
        {instances.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">This organization has no instances.</p>
        ) : (
          <ul className="mt-4 flex flex-col gap-4">
            {instances.map((instance) => (
              <li key={instance.instanceId} className="card p-5 sm:p-6">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h3 className="text-base font-semibold">{instance.displayName}</h3>
                    <p className="text-sm text-muted-foreground">{instance.subdomain}</p>
                    <p className="text-sm text-muted-foreground">
                      Instance id: <code>{instance.instanceId}</code>
                    </p>
                  </div>
                  {instance.observedStatus === "active" && instanceHref(instance.hostname) ? (
                    <a className="btn btn-primary" href={instanceHref(instance.hostname)}>
                      Open
                    </a>
                  ) : null}
                </div>
                <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">Status</dt>
                    <dd>{instance.observedStatus}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Version</dt>
                    <dd>{instance.appVersion}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Size</dt>
                    <dd>{instance.size}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Created</dt>
                    <dd>{formatTime(instance.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Last active</dt>
                    <dd>{formatTime(instance.lastActiveAt)}</dd>
                  </div>
                </dl>
                <div className="mt-4 flex flex-wrap gap-2">
                  {instance.observedStatus === "active" ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        run(`/api/cloud/instances/${instance.instanceId}/stop/`, { method: "POST" })
                      }
                    >
                      Stop
                    </button>
                  ) : null}
                  {instance.observedStatus === "stopped" || instance.observedStatus === "failed" ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        run(`/api/cloud/instances/${instance.instanceId}/resume/`, {
                          method: "POST",
                        })
                      }
                    >
                      Resume
                    </button>
                  ) : null}
                  {instance.observedStatus === "deleting" ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        run(`/api/cloud/instances/${instance.instanceId}/cancel-delete/`, {
                          method: "POST",
                        })
                      }
                    >
                      Cancel delete
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const body = await run(
                        `/api/cloud/instances/${instance.instanceId}/backup/`,
                        {
                          method: "POST",
                        },
                      );
                      const backup = body?.backup as { backupId?: string } | undefined;
                      if (backup?.backupId) {
                        setLastBackupId(backup.backupId);
                        setRestoreBackupId(backup.backupId);
                        setRestoreTarget(instance.instanceId);
                      }
                    }}
                  >
                    Backup
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      run(`/api/cloud/instances/${instance.instanceId}/rollback/`, {
                        method: "POST",
                      })
                    }
                  >
                    Rollback
                  </button>
                </div>
                <form
                  className="mt-4 flex flex-col gap-2 sm:flex-row"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    await run(`/api/cloud/instances/${instance.instanceId}/upgrade/`, {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({
                        appVersion: (upgradeVersion[instance.instanceId] ?? "").trim() || undefined,
                      }),
                    });
                  }}
                >
                  <label className="text-sm sm:flex-1">
                    Upgrade version
                    <input
                      className="mt-1 w-full rounded-md border border-border px-3 py-2"
                      value={upgradeVersion[instance.instanceId] ?? ""}
                      onChange={(event) =>
                        setUpgradeVersion((current) => ({
                          ...current,
                          [instance.instanceId]: event.target.value,
                        }))
                      }
                    />
                  </label>
                  <button type="submit" className="btn self-end">
                    Upgrade
                  </button>
                </form>
                {instance.observedStatus !== "deleting" ? (
                  <form
                    className="mt-4 flex flex-col gap-2 sm:flex-row"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      await run(`/api/cloud/instances/${instance.instanceId}/delete/`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({
                          confirmText: confirm[instance.instanceId] ?? "",
                        }),
                      });
                    }}
                  >
                    <label className="text-sm sm:flex-1">
                      Type {instance.hostname} to delete
                      <input
                        className="mt-1 w-full rounded-md border border-border px-3 py-2"
                        value={confirm[instance.instanceId] ?? ""}
                        onChange={(event) =>
                          setConfirm((current) => ({
                            ...current,
                            [instance.instanceId]: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <button type="submit" className="btn self-end">
                      Delete
                    </button>
                  </form>
                ) : (
                  <p className="mt-4 text-sm text-muted-foreground">
                    Delete finishes after {formatTime(instance.deleteAfter)}.
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="restore-title" className="card p-5 sm:p-6">
        <h2 id="restore-title" className="text-base font-semibold">
          Restore a backup
        </h2>
        <form
          className="mt-4 grid gap-3 sm:grid-cols-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const body = await run("/api/cloud/restore/", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                backupId: restoreBackupId,
                targetInstanceId: restoreTarget,
              }),
            });
            if (body) setNotice("The restore finished.");
          }}
        >
          <label className="text-sm">
            Backup id
            <input
              className="mt-1 w-full rounded-md border border-border px-3 py-2"
              value={restoreBackupId}
              onChange={(event) => setRestoreBackupId(event.target.value)}
              required
            />
          </label>
          <label className="text-sm">
            Target instance id
            <input
              className="mt-1 w-full rounded-md border border-border px-3 py-2"
              value={restoreTarget}
              onChange={(event) => setRestoreTarget(event.target.value)}
              required
            />
          </label>
          <div className="sm:col-span-2">
            <button type="submit" className="btn">
              Restore
            </button>
          </div>
        </form>
      </section>

      <section aria-labelledby="agent-token-title" className="card p-5 sm:p-6">
        <h2 id="agent-token-title" className="text-base font-semibold">
          Agent token
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          An agent uses this token on the Cloud MCP endpoint. The page shows the token once.
        </p>
        <button
          type="button"
          className="btn mt-4"
          onClick={async () => {
            const body = await run("/api/cloud/tokens/", { method: "POST" });
            if (body && typeof body.token === "string") setToken(body.token);
          }}
        >
          Issue token
        </button>
      </section>
    </div>
  );
}
