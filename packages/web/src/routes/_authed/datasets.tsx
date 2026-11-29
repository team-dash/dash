import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import type { DataSourceRecord } from "@dash/core";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Select, type SelectOption } from "~/components/Select";
import { Badge, Button, Card, EmptyState, Field, Panel } from "~/components/ui";
import { api } from "~/lib/api";
import type { ExportPreferences, ImportedDataset } from "~/merge/contracts";
import { DATA_SOURCE_KIND_LABELS } from "~/merge/kind-labels";

export const Route = createFileRoute("/_authed/datasets")({
  component: DatasetsPage,
});

function DatasetsPage() {
  const { workspace } = useWorkspace();
  const canEdit = workspace.role !== "viewer";
  const queryClient = useQueryClient();
  const preferences = useQuery({
    queryKey: ["export-preference"],
    queryFn: async () => {
      const payload = await api<{ preferences: ExportPreferences }>("/api/export-preference");
      return payload.preferences;
    },
  });
  const datasets = useQuery({
    queryKey: ["datasets"],
    queryFn: async () => {
      const payload = await api<{ datasets: ImportedDataset[] }>("/api/datasets");
      return payload.datasets;
    },
  });

  return (
    <>
      <PageHeader
        title="Datasets"
        description="Datasets that a connected model saved after you confirmed a merge."
      />
      <PageBody column="wide" className="space-y-8">
        {canEdit ? (
          <Panel
            title="Preferred provider"
            note="Export uses this data source unless you name another one."
          >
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
        <Panel title="Saved datasets" note="Each dataset keeps the two sources and the merge spec.">
          {datasets.isError ? (
            <p role="alert" className="text-negative">
              Dash could not load datasets.
            </p>
          ) : null}
          {datasets.data && datasets.data.length > 0 ? (
            <div className="card table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Rows</th>
                    <th scope="col">Sources</th>
                    <th scope="col">Added</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.data.map((dataset) => (
                    <tr key={dataset.id}>
                      <td>
                        <div className="font-medium">{dataset.name}</div>
                        <div className="max-w-sm truncate text-[13px] text-muted-foreground">
                          {dataset.provenance.spec.sourceA.resource} and {dataset.provenance.spec.sourceB.resource}
                        </div>
                      </td>
                      <td className="tabular">
                        {dataset.rowCount}
                        {dataset.truncated ? (
                          <Badge tone="warning" className="ml-2">
                            Partial
                          </Badge>
                        ) : null}
                      </td>
                      <td>
                        {dataset.provenance.leftDataSourceName} and {dataset.provenance.rightDataSourceName}
                      </td>
                      <td className="tabular text-[13px] text-muted-foreground">
                        {new Date(dataset.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {datasets.data?.length === 0 ? (
            <EmptyState title="No datasets yet.">
              A connected model can save a dataset here after you confirm the merge.
            </EmptyState>
          ) : null}
        </Panel>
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
        <Select
          value={selectedId}
          options={options}
          onValueChange={setProviderId}
          aria-label="Preferred provider"
        />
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
