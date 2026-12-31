import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { api } from "~/lib/api";
import { useLinkToken } from "~/lib/use-link-token";
import { AuthCard, Button, Field, FullPageMessage, TextInput } from "~/components/ui";

export const Route = createFileRoute("/reset-password")({
  component: ResetPasswordPage,
});

const LOGIN = (
  <Link to="/login" className="link">
    Back to sign-in
  </Link>
);

function ResetPasswordPage() {
  const token = useLinkToken();
  if (token === undefined) return <FullPageMessage>Loading…</FullPageMessage>;
  return token ? <NewPasswordForm key={token} token={token} /> : <RequestForm />;
}

function useSubmit(path: string, body: unknown) {
  const [state, setState] = useState<{ pending: boolean; done: boolean; error: string | null }>({
    pending: false,
    done: false,
    error: null,
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    setState({ pending: true, done: false, error: null });
    try {
      await api(path, { method: "POST", body: JSON.stringify(body) });
      setState({ pending: false, done: true, error: null });
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "The request failed";
      setState({ pending: false, done: false, error });
    }
  }
  return { ...state, onSubmit: (event: FormEvent) => void submit(event) };
}

function RequestForm() {
  const [email, setEmail] = useState("");
  const { pending, done, error, onSubmit } = useSubmit("/api/auth/password-reset/request", { email });
  if (done) {
    return (
      <AuthCard title="Look at your email" subtitle="The link works one time, for 1 hour." footer={LOGIN}>
        <p className="text-muted-foreground">If {email} has an account, Dash sent a link to it.</p>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title="Reset your password"
      subtitle="Dash sends a link to your email address."
      onSubmit={onSubmit}
      footer={LOGIN}
    >
      <Field label="Email">
        <TextInput
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          autoComplete="email"
          required
        />
      </Field>
      {error ? <p className="text-negative">{error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending} className="w-full">
        {pending ? "Please wait…" : "Send the link"}
      </Button>
    </AuthCard>
  );
}

function NewPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const { pending, done, error, onSubmit } = useSubmit("/api/auth/password-reset", { token, password });
  if (done) {
    return (
      <AuthCard title="Your password changed" subtitle="Sign in with the new password." footer={LOGIN}>
        <p className="text-muted-foreground">
          All your sessions, API tokens, and agents stopped. Create new tokens where you need them.
        </p>
      </AuthCard>
    );
  }
  return (
    <AuthCard
      title="Set a new password"
      subtitle="This also signs you out on each device, and stops your API tokens and agents."
      onSubmit={onSubmit}
      footer={LOGIN}
    >
      <Field label="New password">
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
        {pending ? "Please wait…" : "Set the password"}
      </Button>
    </AuthCard>
  );
}
