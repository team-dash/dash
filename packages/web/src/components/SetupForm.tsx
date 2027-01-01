import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { api } from "~/lib/api";
import { AuthCard, Button, Field, TextInput } from "~/components/ui";

function values(event: FormEvent<Element>): Record<string, string> {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget as HTMLFormElement)) as Record<string, string>;
}

const post = (path: string) => (body: Record<string, string>) => api(path, { method: "POST", body: JSON.stringify(body) });

/** The first use of a server: the setup token, and then the first System Admin. */
export function SetupForm() {
  const [token, setToken] = useState<string>();
  return token === undefined ? <TokenForm onToken={setToken} /> : <AccountForm token={token} />;
}

function TokenForm({ onToken }: { onToken: (token: string) => void }) {
  const check = useMutation({
    mutationFn: post("/api/setup/token"),
    onSuccess: (_, { token }) => onToken(token!),
  });
  return (
    <AuthCard
      title="Set up Dash"
      subtitle="Enter the setup token of this server."
      onSubmit={(event) => check.mutate(values(event))}
    >
      <Field label="Setup token" hint="This is the value of SETUP_TOKEN on the server.">
        <TextInput name="token" type="password" autoComplete="off" required />
      </Field>
      {check.isError ? (
        <p role="alert" className="text-negative">
          {check.error.message}
        </p>
      ) : null}
      <Button variant="primary" type="submit" disabled={check.isPending} className="w-full">
        {check.isPending ? "Please wait…" : "Continue"}
      </Button>
    </AuthCard>
  );
}

function AccountForm({ token }: { token: string }) {
  const create = useMutation({
    mutationFn: post("/api/setup"),
    // The server now has a session and no open setup. A page load reads both of them together.
    onSuccess: () => window.location.assign("/system"),
  });
  return (
    <AuthCard
      title="Create the first System Admin"
      subtitle="A System Admin manages all organizations of this server."
      onSubmit={(event) => create.mutate({ ...values(event), token })}
    >
      <Field label="First name">
        <TextInput name="firstName" autoComplete="given-name" maxLength={39} required />
      </Field>
      <Field label="Last name">
        <TextInput name="lastName" autoComplete="family-name" maxLength={39} required />
      </Field>
      <Field label="Email">
        <TextInput name="email" type="email" autoComplete="username" required />
      </Field>
      <Field label="Password" hint="Use 8 characters or more.">
        <TextInput name="password" type="password" autoComplete="new-password" minLength={8} required />
      </Field>
      {create.isError ? (
        <p role="alert" className="text-negative">
          {create.error.message}
        </p>
      ) : null}
      <Button variant="primary" type="submit" disabled={create.isPending} className="w-full">
        {create.isPending ? "Please wait…" : "Create account"}
      </Button>
    </AuthCard>
  );
}
