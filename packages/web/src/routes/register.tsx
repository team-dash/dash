import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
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
  return (
    <AuthCard
      title="You need an invitation"
      subtitle="An administrator of an organization sends it to your email."
      footer={
        <Link to="/login" className="link">
          Log in
        </Link>
      }
    />
  );
}

function OwnerInviteForm() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/owner-invite", {
        method: "POST",
        body: JSON.stringify({ name, email, password, token }),
      });
      setSentTo(email);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The owner invite failed");
    } finally {
      setPending(false);
    }
  }

  if (sentTo) {
    return <AuthCard title="Confirm your email address" subtitle={`Open the link that Dash sent to ${sentTo}.`} />;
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
