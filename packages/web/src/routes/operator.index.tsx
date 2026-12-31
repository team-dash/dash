import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import type { OperatorOrganization } from "@dash/core";
import { ApiError, api } from "~/lib/api";
import { useLinkToken } from "~/lib/use-link-token";
import { accountChange, changesFor, createOrganizationChange } from "~/components/operator-changes";
import { OperatorConfirm, type OperatorChange } from "~/components/operator-confirm";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select } from "~/components/Select";
import {
  AuthCard,
  Badge,
  Button,
  EmptyState,
  Field,
  FullPageMessage,
  Panel,
  TextInput,
  type BadgeTone,
} from "~/components/ui";

export const Route = createFileRoute("/operator/")({
  component: OperatorPage,
});

interface Operator {
  email: string;
  name: string;
}

interface AuditEntry {
  _id: string;
  at: string;
  operator: string;
  action: string;
  result: "started" | "failed";
  target: string;
  detail: string | null;
}

const SESSION = ["operator", "session"];

function OperatorPage() {
  const token = useLinkToken();
  const session = useQuery({
    queryKey: SESSION,
    queryFn: async () => {
      try {
        return (await api<{ operator: Operator }>("/operator/api/session")).operator;
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) return null;
        throw cause;
      }
    },
  });
  if (token === undefined || session.isPending) return <FullPageMessage>Loading…</FullPageMessage>;
  if (session.isError) return <FullPageMessage tone="error">{session.error.message}</FullPageMessage>;
  if (session.data) return <OperatorArea operator={session.data} />;
  return token ? <SetupForm token={token} /> : <SignInForm />;
}

function useSignIn(path: string, onDone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Record<string, string>) =>
      api<{ operator: Operator }>(path, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: ({ operator }) => {
      onDone?.();
      queryClient.setQueryData(SESSION, operator);
    },
  });
}

function formValues(event: FormEvent<Element>): Record<string, string> {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget as HTMLFormElement)) as Record<string, string>;
}

function SignInForm() {
  const signIn = useSignIn("/operator/api/session");
  return (
    <AuthCard
      title="Operator sign-in"
      subtitle="Operators create and stop organizations. Your normal account does not work here."
      onSubmit={(event) => signIn.mutate(formValues(event))}
    >
      <Field label="Email">
        <TextInput name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password">
        <TextInput name="password" type="password" autoComplete="current-password" required />
      </Field>
      {signIn.isError ? <p className="text-negative">{signIn.error.message}</p> : null}
      <Button variant="primary" type="submit" disabled={signIn.isPending} className="w-full">
        {signIn.isPending ? "Signing in…" : "Sign in"}
      </Button>
    </AuthCard>
  );
}

function SetupForm({ token }: { token: string }) {
  // The token does not work again. Remove it from the address, so that a reload shows the sign-in form.
  const setup = useSignIn("/operator/api/setup", () => window.history.replaceState(null, "", "/operator"));
  return (
    <AuthCard
      title="Create an operator"
      subtitle="An operator has a separate sign-in. Do not use the password of your normal account."
      onSubmit={(event) => setup.mutate({ ...formValues(event), token })}
    >
      <Field label="Name">
        <TextInput name="name" autoComplete="name" maxLength={120} required />
      </Field>
      <Field label="Email">
        <TextInput name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password" hint="Use 12 characters or more.">
        <TextInput name="password" type="password" autoComplete="new-password" minLength={12} required />
      </Field>
      {setup.isError ? <p className="text-negative">{setup.error.message}</p> : null}
      <Button variant="primary" type="submit" disabled={setup.isPending} className="w-full">
        {setup.isPending ? "Please wait…" : "Create operator"}
      </Button>
    </AuthCard>
  );
}

function OperatorArea({ operator }: { operator: Operator }) {
  const [change, setChange] = useState<OperatorChange>();
  const [message, setMessage] = useState<string>();
  const signOut = useMutation({
    mutationFn: () => api("/operator/api/session", { method: "DELETE" }),
    // A full page load removes everything that this page read.
    onSuccess: () => window.location.assign("/operator"),
  });
  const open = (next: OperatorChange) => {
    setMessage(undefined);
    setChange(next);
  };
  return (
    <main className="min-h-dvh bg-background">
      <PageHeader
        title="Operator"
        description={`${operator.name} (${operator.email}). This session ends after 30 minutes.`}
        actions={
          <Button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
            Sign out
          </Button>
        }
      />
      <PageBody column="wide">
        {message ? (
          <p role="status" className="text-positive">
            {message}
          </p>
        ) : null}
        <Organizations onChange={open} />
        <Panel
          title="Accounts"
          note="One account can belong to more than one organization. Only an operator can disable it."
          actions={
            <Button type="button" onClick={() => open(accountChange)}>
              Disable or enable an account
            </Button>
          }
        >
          {null}
        </Panel>
        <AuditLog />
      </PageBody>
      {change ? (
        <OperatorConfirm
          key={change.title}
          change={change}
          onClose={(done) => {
            setChange(undefined);
            if (done) setMessage(done);
          }}
        />
      ) : null}
    </main>
  );
}

const STATUS: Record<OperatorOrganization["status"], [label: string, tone: BadgeTone]> = {
  provisioning: ["Not complete", "warning"],
  active: ["Active", "positive"],
  suspended: ["Suspended", "warning"],
  deleting: ["Deletion on", "negative"],
  deleted: ["Deleted", "negative"],
};

function Organizations({ onChange }: { onChange: (change: OperatorChange) => void }) {
  const list = useQuery({
    queryKey: ["operator", "organizations"],
    queryFn: async () =>
      (await api<{ organizations: OperatorOrganization[] }>("/operator/api/organizations")).organizations,
  });
  return (
    <Panel
      title="Organizations"
      note="You manage the organizations, but you cannot see their data here."
      actions={
        <Button type="button" variant="primary" onClick={() => onChange(createOrganizationChange)}>
          Create an organization
        </Button>
      }
    >
      {list.isError ? (
        <p className="text-negative">{list.error.message}</p>
      ) : !list.data ? (
        <p className="text-muted-foreground">Loading organizations…</p>
      ) : list.data.length === 0 ? (
        <EmptyState title="No organizations">Create the first organization of this server.</EmptyState>
      ) : (
        <div className="card table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Status</th>
                <th>Id</th>
                <th>Created</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((organization) => (
                <OrganizationRow key={organization.id} organization={organization} onChange={onChange} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function OrganizationRow({
  organization,
  onChange,
}: {
  organization: OperatorOrganization;
  onChange: (change: OperatorChange) => void;
}) {
  const [label, tone] = STATUS[organization.status];
  const changes = changesFor(organization);
  return (
    <tr>
      <td className="font-medium">
        {organization.name}
        {organization.main ? <span className="ml-2 text-xs text-muted-foreground">(first)</span> : null}
      </td>
      <td className="whitespace-nowrap">
        <Badge tone={tone}>{label}</Badge>
        {organization.needsAdmin ? (
          <Badge tone="warning" className="ml-2">
            No admin
          </Badge>
        ) : null}
        {organization.unavailable ? (
          <Badge tone="negative" className="ml-2">
            Database error
          </Badge>
        ) : null}
        {organization.deleteAfter ? (
          <span className="ml-2 text-[13px] text-muted-foreground">
            {new Date(organization.deleteAfter).toLocaleDateString()}
          </span>
        ) : null}
      </td>
      <td className="font-mono text-xs text-muted-foreground">{organization.id}</td>
      <td className="tabular whitespace-nowrap text-muted-foreground">
        {new Date(organization.createdAt).toLocaleDateString()}
      </td>
      <td className="text-right">
        <Select
          aria-label={`Change ${organization.name}`}
          value=""
          placeholder="Change…"
          options={changes.map((change) => ({ value: change.title, label: change.title }))}
          onValueChange={(title) => {
            const change = changes.find((item) => item.title === title);
            if (change) onChange(change);
          }}
          className="w-44"
        />
      </td>
    </tr>
  );
}

function AuditLog() {
  const audit = useQuery({
    queryKey: ["operator", "audit"],
    queryFn: async () => (await api<{ entries: AuditEntry[] }>("/operator/api/audit")).entries,
  });
  return (
    <Panel title="Audit log" note="The last 200 lines. Dash writes a line before each change.">
      {audit.isError ? (
        <p className="text-negative">{audit.error.message}</p>
      ) : !audit.data ? (
        <p className="text-muted-foreground">Loading the audit log…</p>
      ) : (
        <div className="card table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Operator</th>
                <th>Action</th>
                <th>Target</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {audit.data.map((entry) => (
                <tr key={entry._id}>
                  <td className="tabular whitespace-nowrap text-muted-foreground">
                    {new Date(entry.at).toLocaleString()}
                  </td>
                  <td>{entry.operator}</td>
                  <td className="whitespace-nowrap">
                    {entry.action.replaceAll("_", " ")}
                    {entry.result === "failed" ? (
                      <Badge tone="negative" className="ml-2">
                        Failed
                      </Badge>
                    ) : null}
                  </td>
                  <td>{entry.target}</td>
                  <td className="text-muted-foreground">{entry.detail ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
