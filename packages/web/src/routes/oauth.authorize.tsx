import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import type { AccountOrganizations, ApiTokenScope, Workspace } from "@dash/core";
import { api, ApiError } from "~/lib/api";
import { ORGANIZATION_HEADER } from "~/lib/organization";
import { Select } from "~/components/Select";
import { AuthCard, Button, Field, TextInput, FullPageMessage } from "~/components/ui";

interface AuthorizationPreview {
  client?: { name: string; redirectHost: string };
  requestedScopes?: ApiTokenScope[];
  error?: { message: string };
  redirectTo?: string | null;
}

export const Route = createFileRoute("/oauth/authorize")({
  // The consent page must not load in a frame. A frame lets a different site trick a click.
  headers: () => ({
    "x-frame-options": "DENY",
    "content-security-policy": "frame-ancestors 'none'",
  }),
  head: () => ({ meta: [{ title: "Create an agent — Dash" }] }),
  component: AuthorizePage,
});

/**
 * The raw query string of the authorization request. The router parses search
 * values as JSON, which can change a `state` such as "123" into a number.
 * Read the browser location instead. It exists only after mount.
 */
function useAuthorizationQuery(): string | undefined {
  const [query, setQuery] = useState<string>();
  useEffect(() => setQuery(window.location.search), []);
  return query;
}

function AuthorizePage() {
  const navigate = useNavigate();
  const query = useAuthorizationQuery();
  // The account query needs no organization. The person selects one on this page.
  const me = useQuery({
    queryKey: ["account-organizations"],
    queryFn: () => api<AccountOrganizations>("/api/account/organizations"),
    retry: false,
  });
  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  const preview = useQuery({
    queryKey: ["oauth-authorize", query],
    queryFn: () => api<AuthorizationPreview>(`/api/oauth/authorize${query ?? ""}`),
    enabled: query !== undefined && me.isSuccess,
    retry: false,
  });
  useEffect(() => {
    if (signedOut && query !== undefined) {
      void navigate({
        to: "/login",
        search: { redirect: `${window.location.pathname}${query}` },
        replace: true,
      });
    }
  }, [signedOut, query, navigate]);

  if (me.isError && !signedOut) {
    return <Unavailable message={me.error.message} />;
  }
  if (preview.isError) {
    return <Unavailable message={preview.error.message} />;
  }
  if (!me.data || !preview.data) {
    return <FullPageMessage>Loading…</FullPageMessage>;
  }
  if (!preview.data.client) {
    return (
      <Unavailable
        message={preview.data.error?.message ?? "This connection request is not valid."}
        redirectTo={preview.data.redirectTo ?? undefined}
      />
    );
  }
  return (
    <ConsentForm
      query={query ?? ""}
      account={me.data}
      client={preview.data.client}
      requestedScopes={preview.data.requestedScopes ?? []}
    />
  );
}

function Unavailable({ message, redirectTo }: { message: string; redirectTo?: string }) {
  return (
    <AuthCard title="Cannot connect the agent" subtitle={message}>
      {redirectTo ? (
        <Button type="button" className="w-full" onClick={() => window.location.assign(redirectTo)}>
          Return to the agent
        </Button>
      ) : (
        <p className="text-muted-foreground">Start the connection again from your agent.</p>
      )}
    </AuthCard>
  );
}

function ConsentForm({
  query,
  account: { multiTenant, account: user, organizations },
  client,
  requestedScopes,
}: {
  query: string;
  account: AccountOrganizations;
  client: { name: string; redirectHost: string };
  requestedScopes: ApiTokenScope[];
}) {
  // With more than one organization, the person must select one. Dash does not guess.
  const [organizationId, setOrganizationId] = useState(organizations.length === 1 ? organizations[0]!.id : "");
  const organizationHeader: HeadersInit = organizationId ? { [ORGANIZATION_HEADER]: organizationId } : {};
  const workspacesQuery = useQuery({
    queryKey: ["workspaces", user.id, organizationId],
    queryFn: async () =>
      (await api<{ workspaces: Workspace[] }>("/api/workspaces", { headers: organizationHeader })).workspaces,
    enabled: !multiTenant || organizationId !== "",
  });
  const workspaces = workspacesQuery.data ?? [];
  const personal = workspaces.find((item) => item.ownerId === user.id) ?? workspaces[0];
  const [name, setName] = useState(client.name);
  const [selectedWorkspaceId, setWorkspaceId] = useState("");
  const workspaceId = workspaces.some((item) => item.id === selectedWorkspaceId)
    ? selectedWorkspaceId
    : (personal?.id ?? "");
  const workspace = workspaces.find((item) => item.id === workspaceId);
  const canWrite = workspace !== undefined && workspace.role !== "viewer";
  const [write, setWrite] = useState(requestedScopes.includes("write"));
  const [role, setRole] = useState<"data_analyst" | "data_management" | "">("");
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(decision: "approve" | "deny") {
    setPending(decision);
    setError(null);
    try {
      const payload = await api<{ redirectTo: string }>("/api/oauth/authorize", {
        method: "POST",
        headers: { ...organizationHeader, "x-dash-workspace-id": workspaceId },
        body: JSON.stringify({ query, decision, name: name.trim(), write: write && canWrite, role }),
      });
      window.location.assign(payload.redirectTo);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the agent");
      setPending(null);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void decide("approve");
  }

  return (
    <AuthCard
      title="Create an agent"
      subtitle={`${client.name} wants to use Dash through MCP.`}
      onSubmit={onSubmit}
      footer={
        <>
          You are signed in as {user.email}. After you create the agent, Dash sends you back to{" "}
          <span className="font-medium text-foreground">{client.redirectHost}</span>. Revoke the agent at any time on
          the Agents page.
        </>
      }
    >
      <Field label="Agent name">
        <TextInput required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      {multiTenant ? (
        <Field label="Organization">
          <Select
            value={organizationId}
            placeholder="Select an organization"
            options={organizations.map((item) => ({ value: item.id, label: item.name }))}
            onValueChange={setOrganizationId}
          />
        </Field>
      ) : null}
      {workspacesQuery.isError ? (
        <p role="alert" className="text-negative">{workspacesQuery.error.message}</p>
      ) : null}
      <Field label="Workspace">
        <Select
          value={workspaceId}
          placeholder="Select a workspace"
          options={workspaces.map((item) => ({ value: item.id, label: item.name }))}
          onValueChange={setWorkspaceId}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="field-label">Access</legend>
        <label className="check-row flex items-center gap-2">
          <input type="checkbox" checked disabled />
          Read data sources and dashboards
        </label>
        <label className="check-row flex items-center gap-2">
          <input
            type="checkbox"
            checked={write && canWrite}
            disabled={!canWrite}
            onChange={(event) => setWrite(event.target.checked)}
          />
          Create dashboards and add charts
        </label>
        {!canWrite ? (
          <p className="text-muted-foreground">You have viewer access to this workspace, so the agent can only read.</p>
        ) : null}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="field-label">Role</legend>
        <label className="check-row flex items-center gap-2">
          <input type="radio" name="refresh-role" checked={role === "data_analyst"} onChange={() => setRole("data_analyst")} />
          Data Analyst
        </label>
        <label className="check-row flex items-center gap-2">
          <input
            type="radio"
            name="refresh-role"
            checked={role === "data_management"}
            onChange={() => setRole("data_management")}
          />
          Data Management
        </label>
        <p className="text-[13px] text-muted-foreground">Select one role. Nothing is selected until you choose.</p>
      </fieldset>
      {error ? <p role="alert" className="text-negative">{error}</p> : null}
      <div className="flex gap-3">
        <Button variant="primary" type="submit" className="flex-1" disabled={pending !== null || !name.trim() || !workspaceId || !role}>
          {pending === "approve" ? "Please wait…" : "Create agent"}
        </Button>
        <Button type="button" disabled={pending !== null} onClick={() => void decide("deny")}>
          Cancel
        </Button>
      </div>
    </AuthCard>
  );
}
