import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import type { AccountOrganizations, InvitationPreview } from "@dash/core";
import { USER_ROLE_LABELS } from "@dash/core";
import { api } from "~/lib/api";
import { invitationTokenFromHash } from "~/lib/invitation";
import { AuthCard, Button, Field, TextInput, FullPageMessage } from "~/components/ui";

export const Route = createFileRoute("/invite")({
  component: InvitePage,
});

/**
 * `undefined` until mounted: the fragment exists only in the browser, never in
 * the SSR request. Editing only the fragment does not reload the page, so a
 * second invite link opened in the same tab arrives as a `hashchange`.
 */
function useInvitationToken(): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    const update = () => setToken(invitationTokenFromHash(window.location.hash));
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return token;
}

function InvitePage() {
  const token = useInvitationToken();
  const preview = useQuery({
    queryKey: ["invitation", token],
    queryFn: async () =>
      (
        await api<{ invitation: InvitationPreview }>("/api/auth/invitation", {
          method: "POST",
          body: JSON.stringify({ token }),
        })
      ).invitation,
    enabled: typeof token === "string",
    retry: false,
  });

  if (token === undefined || (token && preview.isPending)) {
    return <FullPageMessage>Loading…</FullPageMessage>;
  }
  if (!token || preview.isError || !preview.data) {
    return <InvitationUnavailable />;
  }
  return <AcceptForm key={token} token={token} invitation={preview.data} />;
}

function InvitationUnavailable() {
  return (
    <AuthCard
      title="Invitation unavailable"
      subtitle="This link is invalid, was already used, was revoked, or has expired."
      footer={
        <Link to="/login" className="link">
          Log in
        </Link>
      }
    >
      <p className="text-muted-foreground">Ask an administrator for a new invite link.</p>
    </AuthCard>
  );
}

function AcceptForm({ token, invitation }: { token: string; invitation: InvitationPreview }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const role = USER_ROLE_LABELS[invitation.role];
  const account = useQuery({
    queryKey: ["account-organizations"],
    queryFn: () => api<AccountOrganizations>("/api/account/organizations"),
    retry: false,
  });
  // The server also compares the email of the signed-in account with the invitation.
  const join = account.data?.multiTenant === true && account.data.account.email === invitation.email;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/invitation/accept", {
        method: "POST",
        body: JSON.stringify(join ? { token, join: true } : { token, name, password }),
      });
      if (join) {
        window.location.assign("/dashboards");
        return;
      }
      // Drop anything cached for a previous account in this browser.
      queryClient.clear();
      await navigate({ to: "/dashboards", replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not accept the invitation");
      setPending(false);
    }
  }

  return (
    <AuthCard
      title={`Join ${invitation.organizationName}`}
      subtitle={
        invitation.invitedByName
          ? `${invitation.invitedByName} invited you with the ${role} role.`
          : `You were invited with the ${role} role.`
      }
      onSubmit={(event) => void onSubmit(event)}
      footer={
        <>
          Already have an account?{" "}
          <Link to="/login" className="link">
            Log in
          </Link>
        </>
      }
    >
      <Field label="Email">
        <TextInput
          type="email"
          value={invitation.email}
          readOnly
          autoComplete="username"
          className="text-muted-foreground"
        />
      </Field>
      {join ? null : (
        <>
      <Field label="Name">
        <TextInput
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="name"
          maxLength={80}
          required
        />
      </Field>
      <Field label="Password">
        <TextInput
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="new-password"
          minLength={8}
          required
        />
      </Field>
        </>
      )}
      {error ? <p className="text-negative">{error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending} className="w-full">
        {pending ? "Please wait…" : join ? `Join ${invitation.organizationName}` : "Accept invitation"}
      </Button>
    </AuthCard>
  );
}
