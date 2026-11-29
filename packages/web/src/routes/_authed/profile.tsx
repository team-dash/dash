import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { USER_ROLE_LABELS, type DataSourceRecord, type ExportPreference } from "@dash/core";
import { exportSupport } from "@dash/export/support";
import { api } from "~/lib/api";
import { fetchMe } from "~/lib/session";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select } from "~/components/Select";
import { Button, Card, Field, Panel, TextInput } from "~/components/ui";

export const Route = createFileRoute("/_authed/profile")({
  component: ProfilePage,
});

function ExportPreferencePanel() {
  const queryClient = useQueryClient();
  const preference = useQuery({
    queryKey: ["export-preference"],
    queryFn: async () => (await api<{ preference: ExportPreference | null }>("/api/users/export-preference")).preference,
  });
  const sources = useQuery({
    queryKey: ["data-sources"],
    queryFn: async () => (await api<{ dataSources: DataSourceRecord[] }>("/api/data-sources")).dataSources,
  });
  const [dataSourceId, setDataSourceId] = useState<string>();
  const [targetName, setTargetName] = useState<string>();
  const [message, setMessage] = useState<string | null>(null);
  const current = preference.data;
  const sourceId = dataSourceId ?? current?.dataSourceId ?? "";
  const source = sources.data?.find((item) => item.id === sourceId);
  const pattern = targetName ?? current?.targetName ?? "{name}";
  const save = useMutation({
    mutationFn: async (next: ExportPreference | null) =>
      api("/api/users/export-preference", { method: "PATCH", body: JSON.stringify(next) }),
    onSuccess: async () => {
      setMessage("Dash saved the export destination.");
      await queryClient.invalidateQueries({ queryKey: ["export-preference"] });
    },
  });

  return (
    <Panel title="Export destination" note="Dash uses this data source when you export a dataset.">
      <Card className="space-y-4 p-5">
        <Field label="Data source">
          <Select
            aria-label="Export data source"
            value={sourceId}
            placeholder="Select a data source"
            onValueChange={setDataSourceId}
            options={(sources.data ?? []).map((item) => {
              const support = exportSupport(item.kind);
              return {
                value: item.id,
                label: item.name,
                description: support.supported ? item.kind : support.reason,
                disabled: !support.supported,
              };
            })}
          />
        </Field>
        <Field label="Target name" hint="Use {name} for the dataset name. Example: exports.{name}.">
          <TextInput value={pattern} onChange={(event) => setTargetName(event.target.value)} />
        </Field>
        {message ? <p className="text-positive">{message}</p> : null}
        {save.isError ? (
          <p className="text-negative">{save.error instanceof Error ? save.error.message : "Could not save the export destination."}</p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            type="button"
            disabled={!source || save.isPending}
            onClick={() => {
              if (!source) return;
              save.mutate({ dataSourceId: source.id, provider: source.kind, targetName: pattern });
            }}
          >
            {save.isPending ? "Dash saves the destination." : "Save destination"}
          </Button>
          <Button
            type="button"
            disabled={!current || save.isPending}
            onClick={() => {
              setDataSourceId("");
              setTargetName("{name}");
              save.mutate(null);
            }}
          >
            Clear destination
          </Button>
        </div>
      </Card>
    </Panel>
  );
}

function ProfilePage() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: fetchMe });
  const [name, setName] = useState<string>();
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async () =>
      api("/api/users/me", {
        method: "PATCH",
        body: JSON.stringify({
          name: name ?? me.data?.name,
          password: password || undefined,
        }),
      }),
    onSuccess: async () => {
      setPassword("");
      setMessage("Profile updated");
      await queryClient.invalidateQueries({ queryKey: ["me"] });
    },
  });

  if (!me.data) {
    return <PageBody className="text-muted-foreground">Loading profile…</PageBody>;
  }

  return (
    <>
      <PageHeader title="Profile" description="Your name and your password in Dash." />
      <PageBody column="narrow">
        <Panel title="Account" note="You cannot change your email address or your role here.">
          <Card className="space-y-4 p-5">
            <Field label="Name">
              <TextInput value={name ?? me.data.name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Field label="Email">
              <TextInput value={me.data.email} disabled />
            </Field>
            <Field label="Role">
              <TextInput value={USER_ROLE_LABELS[me.data.role]} disabled />
            </Field>
            <Field label="New password">
              <TextInput
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Leave blank to keep the current password"
              />
            </Field>
            {message ? <p className="text-positive">{message}</p> : null}
            {save.isError ? (
              <p className="text-negative">
                {save.error instanceof Error ? save.error.message : "Update failed"}
              </p>
            ) : null}
            <Button variant="primary" type="button" onClick={() => save.mutate()} disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save profile"}
            </Button>
          </Card>
        </Panel>
        <ExportPreferencePanel />
      </PageBody>
    </>
  );
}
