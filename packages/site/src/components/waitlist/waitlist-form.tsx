"use client";

import Link from "next/link";
import { useActionState } from "react";
import { cta } from "~/lib/site";
import { type WaitlistFormState, waitlistAction } from "~/server/waitlist-actions";
import { Field } from "../auth/field";
import { FormError } from "../auth/form-error";
import { SubmitButton } from "../auth/submit-button";

const initialState: WaitlistFormState = {};

/**
 * The waitlist form for Dash Cloud access.
 * It calls `waitlistAction`, which reads the fields by name.
 */
export function WaitlistForm() {
  const [state, formAction] = useActionState(waitlistAction, initialState);
  return (
    <form action={formAction} aria-label="Join the waitlist" className="flex flex-col gap-5">
      <FormError message={state.error} />
      {state.message ? (
        <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
          {state.message}
        </p>
      ) : null}
      <Field
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        maxLength={254}
        defaultValue={state.values?.email}
      />
      <Field
        name="name"
        label="Name"
        type="text"
        autoComplete="name"
        maxLength={80}
        hint="Optional."
        defaultValue={state.values?.name}
      />
      <Field
        name="company"
        label="Company"
        type="text"
        autoComplete="organization"
        maxLength={80}
        hint="Optional."
        defaultValue={state.values?.company}
      />
      <div>
        <label htmlFor="field-note" className="field-label">
          Note
        </label>
        <textarea
          id="field-note"
          name="note"
          maxLength={500}
          rows={4}
          defaultValue={state.values?.note}
          className="input min-h-24"
        />
        <p className="mt-1.5 text-[0.8125rem] leading-5 text-muted-foreground">Optional.</p>
      </div>
      <div className="pt-1">
        <SubmitButton>Join the waitlist</SubmitButton>
      </div>
      <p className="text-center text-sm leading-6 text-muted-foreground">
        Do you have an account?{" "}
        <Link href={cta.signIn.href} className="link font-medium">
          {cta.signIn.label}
        </Link>
      </p>
    </form>
  );
}
