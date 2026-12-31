import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api } from "~/lib/api";
import { useLinkToken } from "~/lib/use-link-token";
import { AuthCard, Button, Field, FullPageMessage, TextInput } from "~/components/ui";

export const Route = createFileRoute("/verify-email")({
  component: VerifyEmailPage,
});

function VerifyEmailPage() {
  const token = useLinkToken();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  if (token === undefined) return <FullPageMessage>Loading…</FullPageMessage>;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token, password }) });
      // Drop anything cached for a previous account in this browser.
      queryClient.clear();
      window.location.assign("/dashboards");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not confirm the address");
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Confirm your email address"
      subtitle="Enter your password to confirm this address and to sign in."
      onSubmit={(event) => void onSubmit(event)}
      footer={
        <>
          The link does not work?{" "}
          <Link to="/login" className="link">
            Log in
          </Link>{" "}
          to get a new one.
        </>
      }
    >
      <Field label="Password">
        <TextInput
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          required
        />
      </Field>
      {error ? <p className="text-negative">{error}</p> : null}
      <Button variant="primary" type="submit" disabled={pending || !token} className="w-full">
        {pending ? "Please wait…" : "Confirm and sign in"}
      </Button>
    </AuthCard>
  );
}
