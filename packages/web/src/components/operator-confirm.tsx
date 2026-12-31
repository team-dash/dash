import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api } from "~/lib/api";
import { Button, Field, TextInput } from "~/components/ui";

/** One change of the operator area. Dash asks for the password before it sends the change. */
export interface OperatorChange {
  title: string;
  /** What the change does, in one or two sentences. */
  note?: string;
  confirm: string;
  destructive?: boolean;
  method: "POST" | "PATCH";
  path: string;
  /** Fields for the change. The dialog gives the form data to `body`. */
  fields?: ReactNode;
  body: (form: FormData) => Record<string, unknown>;
  /** The message after the change, from the response. */
  done: (response: Record<string, unknown>) => string;
}

export function OperatorConfirm({
  change,
  onClose,
}: {
  change: OperatorChange;
  onClose: (message?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const send = useMutation({
    mutationFn: (form: FormData) =>
      api<Record<string, unknown>>(change.path, {
        method: change.method,
        body: JSON.stringify({ ...change.body(form), password }),
      }),
    onSuccess: (response) => onClose(change.done(response)),
    // The password was not correct, or the change failed. The person types it again.
    onError: () => setPassword(""),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["operator"] }),
  });

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      onClose={() => onClose()}
      className="m-auto w-full max-w-md rounded-lg border border-border bg-background p-6 text-foreground shadow-dialog backdrop:bg-backdrop"
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          send.mutate(new FormData(event.currentTarget));
        }}
      >
        <div>
          <h2 id={title} className="text-base font-semibold">
            {change.title}
          </h2>
          {change.note ? <p className="mt-1 text-muted-foreground">{change.note}</p> : null}
        </div>
        {change.fields}
        <Field label="Your password">
          <TextInput
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </Field>
        {send.isError ? (
          <p role="alert" className="text-negative">
            {send.error instanceof Error ? send.error.message : "The change failed"}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={() => onClose()}>
            Cancel
          </Button>
          <Button type="submit" variant={change.destructive ? "destructive" : "primary"} disabled={send.isPending}>
            {send.isPending ? "Please wait…" : change.confirm}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
