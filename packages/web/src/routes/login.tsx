import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthBootstrap } from "~/lib/bootstrap";
import { api } from "~/lib/api";
import { cn } from "~/lib/cn";
import { safeRedirectPath } from "~/lib/redirect";
import { AuthCard, Button, Field, TextInput, FullPageMessage, buttonClass } from "~/components/ui";

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => ({
    redirect: typeof search.redirect === "string" && search.redirect ? search.redirect : undefined,
  }),
  component: LoginPage,
});

function LoginPage() {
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
        {detail ?? "Could not load sign-in."}
      </FullPageMessage>
    );
  }
  if (bootstrap.data.needsSetup) {
    return <SetupPrompt />;
  }
  if (bootstrap.data.organizationNeeded) {
    return <OrganizationNeeded />;
  }
  return (
    <LoginForm
      allowRegistration={bootstrap.data.allowRegistration}
      passwordReset={bootstrap.data.emailVerification === true}
    />
  );
}

function SetupPrompt() {
  return (
    <AuthCard
      title="Create the first account"
      subtitle="This organization has no users yet. The first account is the administrator. Additional people register after that, until an admin turns registration off in Settings."
    >
      <Link
        to="/register"
        className={cn(buttonClass("primary"), "w-full")}
      >
        Create administrator
      </Link>
    </AuthCard>
  );
}

function OrganizationNeeded() {
  return (
    <AuthCard title="Create an organization" subtitle="This server has no organization yet.">
      <p className="text-muted-foreground">Run this command in the Dash repository. Then refresh this page.</p>
      <pre className="whitespace-pre-wrap rounded-md border border-border bg-hover p-3 text-xs">
        pnpm org create --name Acme --email you@example.com
      </pre>
      <p className="text-muted-foreground">
        The command sends an invitation. With no email settings, the invitation appears in the terminal.
      </p>
    </AuthCard>
  );
}

function LoginForm({ allowRegistration, passwordReset }: { allowRegistration: boolean; passwordReset: boolean }) {
  const navigate = useNavigate();
  const { redirect } = Route.useSearch();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      const target = safeRedirectPath(redirect, window.location.origin);
      if (target) {
        window.location.assign(target);
        return;
      }
      await navigate({ to: "/dashboards" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Login failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthCard
      title="Welcome back"
      subtitle={
        redirect?.startsWith("/oauth/authorize")
          ? "Sign in to continue. An agent wants to connect to Dash."
          : "Sign in with your organization account."
      }
      onSubmit={(event) => void onSubmit(event)}
      footer={
        allowRegistration ? (
          <>
            New here?{" "}
            <Link to="/register" className="link">
              Create an account
            </Link>
          </>
        ) : (
          <>Need an account? Ask an administrator for an invitation.</>
        )
      }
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
      <Button variant="primary" type="submit" disabled={pending} className="w-full">
        {pending ? "Signing in…" : "Log in"}
      </Button>
      {passwordReset ? (
        <p>
          <Link to="/reset-password" className="link">
            Forgot your password?
          </Link>
        </p>
      ) : null}
    </AuthCard>
  );
}
