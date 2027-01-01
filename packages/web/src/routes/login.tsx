import { createFileRoute, Link, Navigate, useNavigate } from "@tanstack/react-router";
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
  const { redirect } = Route.useSearch();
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
  // A full page load, because a proxy can ask for a sign-in of its own at `/system`.
  if (bootstrap.data.setupNeeded) return <Navigate to="/system" reloadDocument replace />;
  // A System Admin signs in before the first organization exists.
  if (bootstrap.data.organizationNeeded && !redirect?.startsWith("/system")) {
    return <OrganizationNeeded />;
  }
  return <LoginForm ownerInvite={bootstrap.data.ownerInviteRequired} />;
}

function OrganizationNeeded() {
  return (
    <AuthCard title="Create an organization" subtitle="This server has no organization yet.">
      <p className="text-muted-foreground">
        A System Admin creates organizations. If this server has no System Admin, set SETUP_TOKEN on the server and
        open this page again.
      </p>
      <Link to="/login" search={{ redirect: "/system" }} className={cn(buttonClass("primary"), "w-full")}>
        Sign in as a System Admin
      </Link>
    </AuthCard>
  );
}

function LoginForm({ ownerInvite }: { ownerInvite: boolean }) {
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
        ownerInvite ? (
          <>
            New here?{" "}
            <Link to="/register" className="link">
              Use your owner invite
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
      <p>
        <Link to="/reset-password" className="link">
          Forgot your password?
        </Link>
      </p>
    </AuthCard>
  );
}
