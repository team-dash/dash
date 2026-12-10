import { useState } from "react";
import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DataSourceRecord, DatasetPage, DatasetRecord, DatasetVisibility, PublicUser } from "@dash/core";
import { DatasetsView, type DatasetAccessState, type DatasetPreviewState } from "~/components/DatasetsView";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select, type SelectOption } from "~/components/Select";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Button, Card, Field, Panel } from "~/components/ui";
import { api } from "~/lib/api";
import { datasetRowsPath } from "~/lib/dataset-rows";
import type { ExportPreferences } from "~/merge/contracts";
import { DATA_SOURCE_KIND_LABELS } from "~/merge/kind-labels";

export const Route = createFileRoute("/_authed/datasets")({
  component: DatasetsPage,
});

function DatasetsPage() {
  const { workspace, workspaceApi } = useWorkspace();
  const canEdit = workspace.role !== "viewer";
  const queryClient = useQueryClient();
  const { dataset: linkedId } = useSearch({ strict: false });
  const [selectedId, setSelectedId] = useState<string | undefined>(linkedId);
  const [offset, setOffset] = useState(0);
  const preferences = useQuery({
    queryKey: ["export-preference"],
    queryFn: async () => {
      const payload = await api<{ preferences: ExportPreferences }>("/api/export-preference");
      return payload.preferences;
    },
  });
  const list = useQuery({
    queryKey: ["datasets", workspace.id],
    queryFn: async () => (await workspaceApi<{ datasets: DatasetRecord[] }>("/api/datasets")).datasets,
  });
  const selected = list.data?.find((dataset) => dataset.id === selectedId) ?? list.data?.[0];
  const previewQuery = useQuery({
    queryKey: ["dataset-rows", workspace.id, selected?.id, offset],
    enabled: Boolean(selected),
    queryFn: async () => workspaceApi<DatasetPage>(datasetRowsPath(selected!.id, offset)),
  });
  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => (await api<{ members: PublicUser[] }>("/api/members")).members,
  });
  const share = useMutation({
    mutationFn: async (input: { id: string; visibility: DatasetVisibility }) =>
      workspaceApi<{ dataset: DatasetRecord }>(`/api/datasets/${encodeURIComponent(input.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ visibility: input.visibility }),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["datasets", workspace.id] });
    },
  });
  const access: DatasetAccessState = {
    ...(members.data ? { members: members.data } : {}),
    saving: share.isPending,
    ...(share.isError
      ? { error: share.error instanceof Error ? share.error.message : "Dash could not save the access." }
      : {}),
    onSave: (id, visibility) => share.mutate({ id, visibility }),
  };
  const preview: DatasetPreviewState = previewQuery.isError
    ? { status: "error" }
    : previewQuery.data
      ? { status: "ready", page: previewQuery.data }
      : { status: "loading" };

  return (
    <>
      <PageHeader
        title="Datasets"
        description={`The merged datasets of the workspace ${workspace.name}, and the datasets that other people share with you.`}
      />
      <PageBody column="wide" className="space-y-8">
        {canEdit ? (
          <Panel title="Preferred provider" note="Export uses this data source unless you name another one.">
            {preferences.data ? (
              <PreferenceForm
                preferences={preferences.data}
                onSaved={() => {
                  void queryClient.invalidateQueries({ queryKey: ["export-preference"] });
                }}
              />
            ) : preferences.isError ? (
              <p role="alert" className="text-negative">
                Dash could not read the export preference.
              </p>
            ) : (
              <p className="text-muted-foreground">Dash reads your export preference.</p>
            )}
          </Panel>
        ) : null}
        {list.isError ? (
          <p role="alert" className="text-negative">
            {list.error.message}
          </p>
        ) : null}
        {list.data ? (
          <DatasetsView
            datasets={list.data}
            selectedId={selected?.id}
            onSelect={(id) => {
              setSelectedId(id);
              setOffset(0);
              share.reset();
            }}
            offset={offset}
            onOffset={setOffset}
            onRetry={() => void previewQuery.refetch()}
            preview={preview}
            workspaceId={workspace.id}
            access={access}
          />
        ) : null}
      </PageBody>
    </>
  );
}

function PreferenceForm({
  preferences,
  onSaved,
}: {
  preferences: ExportPreferences;
  onSaved: () => void;
}) {
  const sources = useQuery({
    queryKey: ["data-sources"],
    queryFn: async () => {
      const payload = await api<{ dataSources: DataSourceRecord[] }>("/api/data-sources");
      return payload.dataSources;
    },
  });
  const [providerId, setProviderId] = useState<string | null>(null);
  const selectedId = providerId ?? preferences.providerId ?? "";
  const save = useMutation({
    mutationFn: async () => {
      const source = (sources.data ?? []).find((item) => item.id === selectedId);
      return api<{ preferences: ExportPreferences }>("/api/export-preference", {
        method: "PUT",
        body: JSON.stringify({
          providerId: source ? source.id : null,
          providerLabel: source ? source.name : null,
          autoExport: Boolean(source) && preferences.autoExport,
        }),
      });
    },
    onSuccess: () => {
      setProviderId(null);
      onSaved();
    },
  });
  const options: SelectOption[] = [
    { value: "", label: "None" },
    ...(sources.data ?? []).map((source) => ({
      value: source.id,
      label: source.name,
      description: DATA_SOURCE_KIND_LABELS[source.kind],
    })),
  ];
  return (
    <Card className="space-y-4 p-5">
      <Field label="Provider" hint="Dash exports to this data source.">
        <Select value={selectedId} options={options} onValueChange={setProviderId} aria-label="Preferred provider" />
      </Field>
      {save.isError ? (
        <p role="alert" className="text-negative">
          {save.error instanceof Error ? save.error.message : "Dash could not save the preference."}
        </p>
      ) : null}
      <Button variant="primary" type="button" onClick={() => save.mutate()} disabled={save.isPending}>
        {save.isPending ? "Please wait…" : "Save preference"}
      </Button>
    </Card>
  );
}
