import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthBootstrap } from "~/lib/bootstrap";
import { api } from "~/lib/api";
import { AuthCard, Button, Field, TextInput, FullPageMessage } from "~/components/ui";

export const Route = createFileRoute("/register")({
  component: RegisterPage,
});

function RegisterPage() {
  const bootstrap = useQuery({
    queryKey: ["auth-bootstrap"],
    queryFn: () => api<AuthBootstrap>("/api/auth/bootstrap"),
  });

  if (bootstrap.isPending) {
    return <FullPageMessage>Loading…</FullPageMessage>;
  }
  if (bootstrap.isError || !bootstrap.data) {
    const detail = bootstrap.error instanceof Error ? bootstrap.error.message : null;
    return (
      <FullPageMessage tone="error">
        {detail ?? "Could not load registration."}
      </FullPageMessage>
    );
  }
  if (bootstrap.data.ownerInviteRequired) {
    return <OwnerInviteForm />;
  }
  if (!bootstrap.data.allowRegistration) {
    return (
      <AuthCard
        title="Registration is closed"
        subtitle="An administrator has turned off new accounts."
        footer={
          <Link to="/login" className="link">
            Log in
          </Link>
        }
      >
        <p className="text-muted-foreground">Ask an administrator for an invite link if you need access to this organization.</p>
      </AuthCard>
    );
  }

  return (
    <RegisterForm
      needsSetup={bootstrap.data.needsSetup}
      allowedEmailDomains={
        bootstrap.data.needsSetup ? [] : bootstrap.data.allowedEmailDomains
      }
    />
  );
}

function OwnerInviteForm() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/owner-invite", {
        method: "POST",
        body: JSON.stringify({ name, email, password, token }),
      });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["auth-bootstrap"] });
      await navigate({ to: "/dashboards" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The owner invite failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Claim the owner account"
      subtitle="Use the owner invite for this instance. Public registration cannot create the first account."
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
      <Field label="Owner invite">
        <TextInput value={token} onChange={(event) => setToken(event.target.value)} required />
      </Field>
      <Field label="Name">
        <TextInput value={name} onChange={(event) => setName(event.target.value)} required />
      </Field>
      <Field label="Email">
        <TextInput
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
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
      {error ? <p className="text-negative">{error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending} className="w-full">
        {pending ? "Creating…" : "Create owner"}
      </Button>
    </AuthCard>
  );
}

function domainHint(domains: string[]): string | undefined {
  const first = domains[0];
  if (!first) {
    return undefined;
  }
  if (domains.length === 1) {
    return `Use an email at ${first}.`;
  }
  return `Use an email at one of these domains: ${domains.join(", ")}.`;
}

function RegisterForm({
  needsSetup,
  allowedEmailDomains,
}: {
  needsSetup: boolean;
  allowedEmailDomains: string[];
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const hint = domainHint(allowedEmailDomains);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ name, email, password }),
      });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      await queryClient.invalidateQueries({ queryKey: ["auth-bootstrap"] });
      await navigate({ to: "/dashboards" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Registration failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title={needsSetup ? "Create the administrator" : "Create your account"}
      subtitle={
        needsSetup
          ? "The first account becomes the administrator. You can invite others later, or turn registration off in Settings."
          : "Join this organization. An administrator can close registration at any time."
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
      <Field label="Name">
        <TextInput value={name} onChange={(event) => setName(event.target.value)} required />
      </Field>
      <Field label="Email">
        <TextInput
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          required
        />
      </Field>
      {hint ? <p className="text-muted-foreground">{hint}</p> : null}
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
      {error ? <p className="text-negative">{error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending} className="w-full">
        {pending ? "Creating…" : needsSetup ? "Create administrator" : "Create account"}
      </Button>
    </AuthCard>
  );
}
