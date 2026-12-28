"use client";

import Link from "next/link";
import { type FormEvent, useActionState, useEffect, useState } from "react";
import { safeLoginPath } from "~/lib/login-next";
import { signInWithEmailCode } from "~/lib/passwordless-sign-in";
import { cta } from "~/lib/site";
import { type AuthFormState, loginAction } from "~/server/actions";
import { requestPasswordlessAction } from "~/server/passwordless/actions";
import { Field } from "./field";
import { FormError } from "./form-error";
import { SubmitButton } from "./submit-button";

const initialState: AuthFormState = {};

/**
 * The sign-in form for Dash Cloud. It calls `loginAction`, which reads the fields by name.
 * After a refused submit, the email field shows the typed value again.
 */
export function LoginForm({ passwordless = false }: { passwordless?: boolean }) {
  const [state, formAction] = useActionState(loginAction, initialState);
  const [next, setNext] = useState("");
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("next") ?? "";
    const path = safeLoginPath(value);
    setNext(path === "/account/" ? "" : path);
  }, []);
  return (
    <div className="flex flex-col gap-5">
      <form action={formAction} aria-label="Sign in" className="flex flex-col gap-5">
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <FormError message={state.error} />
        <Field
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.values?.email}
        />
        <Field
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          required
        />
        <div className="pt-1">
          <SubmitButton>Sign in</SubmitButton>
        </div>
        <p className="text-center text-sm leading-6 text-muted-foreground">
          Are you new to Dash Cloud?{" "}
          <Link href={cta.cloud.href} className="link font-medium">
            Create an account
          </Link>
        </p>
      </form>
      {passwordless ? <PasswordlessForm next={next} /> : null}
    </div>
  );
}

function PasswordlessForm({ next }: { next: string }) {
  const [state, action] = useActionState(requestPasswordlessAction, {});
  const [linkError, setLinkError] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("passwordless") === "invalid") setLinkError(true);
  }, []);

  return (
    <div className="flex flex-col gap-5 border-t border-border pt-5">
      <p className="text-sm leading-6 text-muted-foreground">
        Or receive a sign-in link and a code by email.
      </p>
      {linkError ? <FormError message="The sign-in link is not valid, or it expired." /> : null}
      {state.sent && state.email ? (
        <PasswordlessCodeForm email={state.email} next={next} />
      ) : (
        <form action={action} aria-label="Email a sign-in link" className="flex flex-col gap-5">
          <FormError message={state.error} />
          <Field
            name="email"
            label="Email"
            type="email"
            autoComplete="email"
            required
            defaultValue={state.email}
          />
          <SubmitButton>Email a sign-in link</SubmitButton>
        </form>
      )}
    </div>
  );
}

/** The code step. The person can also open the link in the same email. */
export function PasswordlessCodeForm({ email, next = "" }: { email: string; next?: string }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await signInWithEmailCode(email, code.trim());
      window.location.assign(safeLoginPath(next));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The sign-in did not complete.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      aria-label="Enter the sign-in code"
      className="flex flex-col gap-5"
    >
      <FormError message={error ?? undefined} />
      <p className="text-sm leading-6 text-muted-foreground">
        Check your email. Open the link, or enter the code. Each one expires in 5 minutes.
      </p>
      <Field
        name="code"
        label="Code"
        type="text"
        autoComplete="one-time-code"
        inputMode="numeric"
        minLength={6}
        maxLength={6}
        required
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      <button
        type="submit"
        disabled={pending}
        aria-busy={pending}
        className="btn btn-primary btn-lg w-full disabled:cursor-wait"
      >
        Sign in with the code
      </button>
    </form>
  );
}
