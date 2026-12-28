"use client";

import { useEffect, useMemo, useState } from "react";

type WorkspaceChoice = { workspaceId: string; name: string; role: string };
type InstanceChoice = {
  instanceId: string;
  displayName: string;
  hostname: string;
  workspaces: WorkspaceChoice[];
};

type Preview = {
  client?: { name: string; redirectHost: string } | null;
  organization?: { id: string; name: string };
  requestedScopes?: string[];
  instances?: InstanceChoice[];
  error?: { message: string };
  redirectTo?: string | null;
};

function safeRedirect(value: string): boolean {
  if (!URL.canParse(value) || value.includes("#")) return false;
  const url = new URL(value);
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return Boolean(url.host);
  if (url.protocol === "http:") {
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  }
  return !["javascript:", "data:", "file:", "vbscript:"].includes(url.protocol);
}

const SCOPE_LABELS: Record<string, string> = {
  "dashboard:read": "Read dashboards",
  "data:query": "Query data",
  "dashboard:write": "Change dashboards",
  "dataset:export": "Export datasets",
};

/** Consent form for one gateway grant. */
export function GatewayConsent({ query }: { query: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [instanceId, setInstanceId] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const selected = useMemo(
    () => preview?.instances?.find((row) => row.instanceId === instanceId),
    [preview, instanceId],
  );

  useEffect(() => {
    void fetch(`/api/cloud/gateway/oauth/authorize/${query}`, { credentials: "same-origin" })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.href = `/login/?next=${encodeURIComponent(`/cloud/oauth/authorize/${query}`)}`;
          return;
        }
        const body = (await response.json()) as Preview;
        setPreview(body);
        const first = body.instances?.[0];
        if (first) {
          setInstanceId(first.instanceId);
          setWorkspaceId(first.workspaces[0]?.workspaceId ?? "");
        }
        setScopes(
          body.requestedScopes?.length ? body.requestedScopes : ["dashboard:read", "data:query"],
        );
      })
      .catch(() => setError("The consent page cannot load this request."));
  }, [query]);

  async function decide(decision: "approve" | "deny") {
    const response = await fetch("/api/cloud/gateway/oauth/authorize/", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, decision, instanceId, workspaceId, scopes }),
    });
    const body = (await response.json()) as { redirectTo?: string; message?: string };
    if (body.redirectTo && safeRedirect(body.redirectTo)) {
      window.location.href = body.redirectTo;
      return;
    }
    setError(body.message ?? "The request is not valid.");
  }

  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p>Load the request.</p>;
  if (!preview.client) {
    return (
      <div>
        <p role="alert">{preview.error?.message ?? "This connection request is not valid."}</p>
        {preview.redirectTo && safeRedirect(preview.redirectTo) ? (
          <p>
            <a href={preview.redirectTo}>Return to the agent</a>
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void decide("approve");
      }}
    >
      <p>
        {preview.client.name} asks to connect. The code goes to {preview.client.redirectHost}.
      </p>
      <p>Organization: {preview.organization?.name}</p>
      <label className="flex flex-col gap-2" htmlFor="gateway-instance">
        Instance
        <select
          id="gateway-instance"
          className="input"
          value={instanceId}
          onChange={(event) => {
            const next = event.target.value;
            setInstanceId(next);
            const match = preview.instances?.find((row) => row.instanceId === next);
            setWorkspaceId(match?.workspaces[0]?.workspaceId ?? "");
          }}
        >
          {(preview.instances ?? []).map((row) => (
            <option key={row.instanceId} value={row.instanceId}>
              {row.displayName} ({row.hostname})
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-2" htmlFor="gateway-workspace">
        Workspace
        <select
          id="gateway-workspace"
          className="input"
          value={workspaceId}
          onChange={(event) => setWorkspaceId(event.target.value)}
        >
          {(selected?.workspaces ?? []).map((row) => (
            <option key={row.workspaceId} value={row.workspaceId}>
              {row.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="flex flex-col gap-2">
        <legend>Scopes</legend>
        {Object.entries(SCOPE_LABELS)
          .filter(([scope]) =>
            (preview.requestedScopes?.length
              ? preview.requestedScopes
              : ["dashboard:read", "data:query"]
            ).includes(scope),
          )
          .map(([scope, label]) => (
            <label key={scope} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(event) => {
                  setScopes((current) =>
                    event.target.checked
                      ? [...current, scope]
                      : current.filter((item) => item !== scope),
                  );
                }}
              />
              {label}
            </label>
          ))}
      </fieldset>
      {(preview.instances ?? []).length === 0 ? (
        <p>Open the instance and accept the owner invite before you connect an agent.</p>
      ) : null}
      <div className="flex gap-3">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!instanceId || !workspaceId || scopes.length === 0}
        >
          Authorize
        </button>
        <button type="button" className="btn" onClick={() => void decide("deny")}>
          Deny
        </button>
      </div>
    </form>
  );
}
