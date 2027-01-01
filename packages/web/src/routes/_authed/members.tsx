import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { UserPlus } from "lucide-react";
import type { PublicInvitation, PublicUser, SystemAccessEntry, UserRole } from "@dash/core";
import { USER_ROLE_LABELS, USER_ROLES } from "@dash/core";
import { api } from "~/lib/api";
import { fetchMe } from "~/lib/session";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select, type SelectOption } from "~/components/Select";
import { Badge, Button, Card, Field, ICON_STROKE, Panel, TextInput } from "~/components/ui";

export const Route = createFileRoute("/_authed/members")({
  component: MembersPage,
});

const ROLE_OPTIONS: SelectOption<UserRole>[] = USER_ROLES.map((value) => ({
  value,
  label: USER_ROLE_LABELS[value],
}));

function useInvite(onSent: (invitation: PublicInvitation) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { email: string; role: UserRole }) =>
      api<{ invitation: PublicInvitation }>("/api/invitations", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: ({ invitation }) => onSent(invitation),
    // The invitation stays open when the email fails. The list then lets the administrator send it again.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["invitations"] }),
  });
}

function MembersPage() {
  const me = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  const isAdmin = me.data?.role === "admin";
  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => (await api<{ members: PublicUser[] }>("/api/members")).members,
  });
  const invitations = useQuery({
    queryKey: ["invitations"],
    queryFn: async () => (await api<{ invitations: PublicInvitation[] }>("/api/invitations")).invitations,
    enabled: isAdmin,
  });
  const access = useQuery({
    queryKey: ["system-access"],
    queryFn: async () => (await api<{ entries: SystemAccessEntry[] }>("/api/system-access")).entries,
    enabled: isAdmin,
  });
  const [sent, setSent] = useState<PublicInvitation | null>(null);

  return (
    <>
      <PageHeader title="Members" description="Everyone with access to this organization." />
      <PageBody column="wide">
        <p className="text-muted-foreground">
          Admins can invite people, change roles, and manage data sources and settings. Users can build
          dashboards and issue their own API tokens.
        </p>

        {isAdmin ? <InviteForm onSent={setSent} /> : null}
        {sent ? (
          <p role="status" className="text-positive">
            Dash sent an invitation to {sent.email} as {USER_ROLE_LABELS[sent.role]}.
          </p>
        ) : null}

        <Panel
          title="Active members"
          actions={
            members.data ? (
              <span className="tabular text-[13px] text-muted-foreground">
                {members.data.length} {members.data.length === 1 ? "person" : "people"}
              </span>
            ) : null
          }
        >
          {members.isError ? (
            <p className="text-negative">
              {members.error instanceof Error ? members.error.message : "Could not load members"}
            </p>
          ) : members.data && me.data ? (
            <MembersTable members={members.data} me={me.data} canManage={isAdmin} />
          ) : (
            <p className="text-muted-foreground">Loading members…</p>
          )}
        </Panel>

        {isAdmin ? (
          <Panel title="Pending invitations">
            {invitations.data && invitations.data.length > 0 ? (
              <InvitationsTable invitations={invitations.data} onSent={setSent} />
            ) : invitations.isError ? (
              <p className="text-negative">
                {invitations.error instanceof Error
                  ? invitations.error.message
                  : "Could not load invitations"}
              </p>
            ) : (
              <p className="text-muted-foreground">
                {invitations.isPending ? "Loading invitations…" : "No open invitations."}
              </p>
            )}
          </Panel>
        ) : null}

        {access.isError ? (
          <p className="text-negative">{access.error.message}</p>
        ) : access.data && access.data.length > 0 ? (
          <Panel title="Access by System Admins" note="A System Admin runs this server. They see the data only as a member.">
            <AccessTable entries={access.data} />
          </Panel>
        ) : null}
      </PageBody>
    </>
  );
}

function InviteForm({
  onSent,
}: {
  onSent: (invitation: PublicInvitation) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const invite = useInvite((invitation) => {
    setEmail("");
    onSent(invitation);
  });

  return (
    <Panel
      title="Invite someone"
      note="Dash sends an invitation by email. The link works once and expires in 7 days."
    >
    <Card className="p-5">
    <form
      onSubmit={(event) => {
        event.preventDefault();
        invite.mutate({ email, role });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
        <Field label="Email">
          <TextInput
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            autoComplete="off"
            required
          />
        </Field>
        <Field label="Role">
          <Select value={role} options={ROLE_OPTIONS} onValueChange={setRole} />
        </Field>
        <Button variant="primary" type="submit" disabled={invite.isPending}>
          <UserPlus size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {invite.isPending ? "Sending…" : "Send invitation"}
        </Button>
      </div>
      {invite.isError ? (
        <p className="mt-3 text-negative">
          {invite.error instanceof Error ? invite.error.message : "Could not create the invitation"}
        </p>
      ) : null}
    </form>
    </Card>
    </Panel>
  );
}

function RoleBadge({ role }: { role: UserRole }) {
  return <Badge>{USER_ROLE_LABELS[role]}</Badge>;
}

function MembersTable({
  members,
  me,
  canManage,
}: {
  members: PublicUser[];
  me: PublicUser;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const adminCount = members.filter((member) => member.role === "admin").length;
  const changeRole = useMutation({
    mutationFn: async (input: { id: string; role: UserRole }) =>
      api<{ member: PublicUser }>(`/api/members/${input.id}`, {
        method: "PATCH",
        body: JSON.stringify({ role: input.role }),
      }),
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["members"] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
      ]);
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => api(`/api/members/${id}`, { method: "DELETE" }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["members"] });
    },
  });

  return (
    <>
      {remove.isError ? (
        <p className="mb-3 text-negative">
          {remove.error instanceof Error ? remove.error.message : "Could not remove the member"}
        </p>
      ) : null}
      {changeRole.isError ? (
        <p className="mb-3 text-negative">
          {changeRole.error instanceof Error ? changeRole.error.message : "Could not change role"}
        </p>
      ) : null}
      <div className="card table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Joined</th>
              {canManage ? <th><span className="sr-only">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {members.map((member) => {
              const isLastAdmin = member.role === "admin" && adminCount === 1;
              const pendingRole =
                changeRole.isPending && changeRole.variables.id === member.id
                  ? changeRole.variables.role
                  : undefined;
              return (
                <tr key={member.id}>
                  <td className="whitespace-nowrap">
                    <span className="font-medium">{member.name}</span>
                    {member.id === me.id ? (
                      <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                    ) : null}
                  </td>
                  <td className="text-muted-foreground">{member.email}</td>
                  <td>
                    {canManage ? (
                      <Select
                        aria-label={`Role for ${member.name}`}
                        value={pendingRole ?? member.role}
                        disabled={changeRole.isPending || isLastAdmin}
                        title={isLastAdmin ? "The organization needs at least one admin" : undefined}
                        options={ROLE_OPTIONS}
                        onValueChange={(role) => changeRole.mutate({ id: member.id, role })}
                        className="w-28"
                      />
                    ) : (
                      <RoleBadge role={member.role} />
                    )}
                  </td>
                  <td className="tabular whitespace-nowrap text-muted-foreground">
                    {new Date(member.createdAt).toLocaleDateString()}
                  </td>
                  {canManage ? (
                    <td className="text-right">
                      {member.id === me.id ? null : (
                        <Button
                          type="button"
                          disabled={remove.isPending}
                          aria-label={`Remove ${member.name}`}
                          onClick={() => {
                            const question = `Remove ${member.name}? Their access, API tokens, and agents in this organization stop now. An administrator receives their personal workspace.`;
                            if (window.confirm(question)) remove.mutate(member.id);
                          }}
                        >
                          Remove
                        </Button>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

const ACCESS_LABELS: Record<SystemAccessEntry["action"], string> = {
  join_organization: "Joined as an admin",
  leave_organization: "Left",
  invite_admin: "Invited an admin",
};

function AccessTable({ entries }: { entries: SystemAccessEntry[] }) {
  return (
    <div className="card table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th>Time</th>
            <th>System Admin</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td className="tabular whitespace-nowrap text-muted-foreground">{new Date(entry.at).toLocaleString()}</td>
              <td>{entry.by}</td>
              <td>{ACCESS_LABELS[entry.action]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InvitationsTable({
  invitations,
  onSent,
}: {
  invitations: PublicInvitation[];
  onSent: (invitation: PublicInvitation) => void;
}) {
  const queryClient = useQueryClient();
  const reissue = useInvite(onSent);
  const revoke = useMutation({
    mutationFn: async (id: string) => api(`/api/invitations/${id}`, { method: "DELETE" }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["invitations"] });
    },
  });
  const failure = reissue.error ?? revoke.error;

  return (
    <>
      {failure ? (
        <p className="mb-3 text-negative">
          {failure instanceof Error ? failure.message : "Could not update the invitation"}
        </p>
      ) : null}
      <div className="card table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Invited by</th>
              <th>Expires</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {invitations.map((invitation) => (
              <tr key={invitation.id}>
                <td>{invitation.email}</td>
                <td>
                  <RoleBadge role={invitation.role} />
                </td>
                <td className="text-muted-foreground">{invitation.invitedBy?.name ?? "—"}</td>
                <td className="whitespace-nowrap">
                  {invitation.status === "expired" ? (
                    <Badge tone="warning">Expired</Badge>
                  ) : (
                    <span className="tabular text-muted-foreground">
                      {new Date(invitation.expiresAt).toLocaleDateString()}
                    </span>
                  )}
                </td>
                <td>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={reissue.isPending}
                      onClick={() =>
                        reissue.mutate({ email: invitation.email, role: invitation.role })
                      }
                    >
                      Send again
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(invitation.id)}
                    >
                      Revoke
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
