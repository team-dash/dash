import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import type { SystemOrganization } from "@dash/core";
import { api } from "~/lib/api";
import { cn } from "~/lib/cn";
import { organizationHref } from "~/lib/organization";
import type { AuthBootstrap } from "~/lib/bootstrap";
import { accountChange, changesFor, createOrganizationChange, systemAdminChange } from "~/components/system-changes";
import { SystemConfirm, type SystemChange } from "~/components/system-confirm";
import { SetupForm } from "~/components/SetupForm";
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
  buttonClass,
  type BadgeTone,
} from "~/components/ui";

export const Route = createFileRoute("/system/")({
  component: SystemPage,
});

interface Account {
  email: string;
  name: string;
  systemAdmin: boolean;
}

interface SystemAdmin {
  email: string;
  name: string;
  disabled: boolean;
}

interface AuditEntry {
  _id: string;
  at: string;
  by: string;
  action: string;
  result: "started" | "failed";
  target: string;
  detail: string | null;
}

const SESSION = ["system", "session"];

function SystemPage() {
  const session = useQuery({
    queryKey: SESSION,
    queryFn: async () => (await api<{ account: Account | null }>("/system/api/session")).account,
  });
  const bootstrap = useQuery({
    queryKey: ["auth-bootstrap"],
    queryFn: () => api<AuthBootstrap>("/api/auth/bootstrap"),
  });
  if (session.isPending || bootstrap.isPending) return <FullPageMessage>Loading…</FullPageMessage>;
  if (session.isError) return <FullPageMessage tone="error">{session.error.message}</FullPageMessage>;
  if (bootstrap.isError) return <FullPageMessage tone="error">{bootstrap.error.message}</FullPageMessage>;
  if (session.data?.systemAdmin) return <SystemArea account={session.data} />;
  if (bootstrap.data.setupNeeded) return <SetupForm />;
  if (!session.data) return <Navigate to="/login" search={{ redirect: "/system" }} />;
  return (
    <AuthCard title="Only for System Admins" subtitle={`You are signed in as ${session.data.email}.`}>
      <p className="text-muted-foreground">Ask a System Admin of this server to give you the role.</p>
      <Link to="/dashboards" className={cn(buttonClass("primary"), "w-full")}>
        Go to your dashboards
      </Link>
    </AuthCard>
  );
}

function SystemArea({ account }: { account: Account }) {
  const [change, setChange] = useState<SystemChange>();
  const [message, setMessage] = useState<string>();
  const signOut = useMutation({
    mutationFn: () => api("/api/auth/logout", { method: "POST" }),
    // A full page load removes everything that this page read. The next sign-in returns here.
    onSuccess: () => window.location.assign("/system"),
  });
  const open = (next: SystemChange) => {
    setMessage(undefined);
    setChange(next);
  };
  return (
    <main className="min-h-dvh bg-background">
      <PageHeader
        title="System"
        description={`You are signed in as ${account.email}. Each change needs your password.`}
        actions={
          <>
            <Link to="/dashboards" className={buttonClass()}>
              Back to Dash
            </Link>
            <Button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
              Sign out
            </Button>
          </>
        }
      />
      <PageBody column="wide">
        {message ? (
          <p role="status" className="text-positive">
            {message}
          </p>
        ) : null}
        <Organizations onChange={open} />
        <SystemAdmins own={account.email} onChange={open} />
        <Panel
          title="Accounts"
          note="One account can belong to more than one organization. Only a System Admin can disable it."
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
        <SystemConfirm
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

function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="card table-scroll">
      <table className="table">
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th key={index}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const ACTIONS = <span className="sr-only">Actions</span>;

function SystemAdmins({ own, onChange }: { own: string; onChange: (change: SystemChange) => void }) {
  const list = useQuery({
    queryKey: ["system", "admins"],
    queryFn: async () => (await api<{ admins: SystemAdmin[] }>("/system/api/admins")).admins,
  });
  return (
    <Panel
      title="System Admins"
      note="A System Admin manages all organizations. The role alone gives no access to their data."
      actions={
        <Button type="button" onClick={() => onChange(systemAdminChange())}>
          Add a System Admin
        </Button>
      }
    >
      {list.isError ? (
        <p className="text-negative">{list.error.message}</p>
      ) : !list.data ? (
        <p className="text-muted-foreground">Loading System Admins…</p>
      ) : (
        <Table head={["Name", "Email", ACTIONS]}>
          {list.data.map((admin) => (
            <tr key={admin.email}>
              <td className="font-medium">
                {admin.name}
                {admin.disabled ? (
                  <Badge tone="warning" className="ml-2">
                    Disabled
                  </Badge>
                ) : null}
              </td>
              <td className="text-muted-foreground">{admin.email}</td>
              <td className="text-right">
                {admin.email === own ? (
                  <span className="text-[13px] text-muted-foreground">You</span>
                ) : (
                  <Button type="button" aria-label={`Remove ${admin.email}`} onClick={() => onChange(systemAdminChange(admin))}>
                    Remove
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Panel>
  );
}

const STATUS: Record<SystemOrganization["status"], [label: string, tone: BadgeTone]> = {
  provisioning: ["Not complete", "warning"],
  active: ["Active", "positive"],
  suspended: ["Suspended", "warning"],
  deleting: ["Deletion on", "negative"],
  deleted: ["Deleted", "negative"],
};

function Organizations({ onChange }: { onChange: (change: SystemChange) => void }) {
  const list = useQuery({
    queryKey: ["system", "organizations"],
    queryFn: async () =>
      (await api<{ organizations: SystemOrganization[] }>("/system/api/organizations")).organizations,
  });
  return (
    <Panel
      title="Organizations"
      note="Join an organization to see its data. Its admins see that you joined."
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
        <Table head={["Name", "Status", "Id", "Created", ACTIONS]}>
          {list.data.map((organization) => (
            <OrganizationRow key={organization.id} organization={organization} onChange={onChange} />
          ))}
        </Table>
      )}
    </Panel>
  );
}

function OrganizationRow({
  organization,
  onChange,
}: {
  organization: SystemOrganization;
  onChange: (change: SystemChange) => void;
}) {
  const [label, tone] = STATUS[organization.status];
  const changes = changesFor(organization);
  return (
    <tr>
      <td className="font-medium">
        {organization.member && organization.status === "active" ? (
          <a className="link" href={organizationHref("/dashboards", organization.id)}>
            {organization.name}
          </a>
        ) : (
          organization.name
        )}
      </td>
      <td className="whitespace-nowrap">
        <Badge tone={tone}>{label}</Badge>
        {organization.needsAdmin ? (
          <Badge tone="warning" className="ml-2">
            No admin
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
          className="ml-auto w-44"
        />
      </td>
    </tr>
  );
}

function AuditLog() {
  const audit = useQuery({
    queryKey: ["system", "audit"],
    queryFn: async () => (await api<{ entries: AuditEntry[] }>("/system/api/audit")).entries,
  });
  return (
    <Panel title="Audit log" note="The last 200 lines. Dash writes a line before each change.">
      {audit.isError ? (
        <p className="text-negative">{audit.error.message}</p>
      ) : !audit.data ? (
        <p className="text-muted-foreground">Loading the audit log…</p>
      ) : (
        <Table head={["Time", "By", "Action", "Target", "Detail"]}>
          {audit.data.map((entry) => (
            <tr key={entry._id}>
              <td className="tabular whitespace-nowrap text-muted-foreground">
                {new Date(entry.at).toLocaleString()}
              </td>
              <td>{entry.by}</td>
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
        </Table>
      )}
    </Panel>
  );
}
