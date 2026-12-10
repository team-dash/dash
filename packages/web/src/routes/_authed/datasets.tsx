import { useState, type ReactNode } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type { DataSourceRecord, DatasetPage, DatasetRecord } from "@dash/core";
import { DatasetDetail, DatasetList, type DatasetPreviewState } from "~/components/DatasetsView";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select, type SelectOption } from "~/components/Select";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Button, Card, EmptyState, Field, ICON_STROKE, Panel } from "~/components/ui";
import { api } from "~/lib/api";
import { datasetRowsPath } from "~/lib/dataset-rows";
import type { ExportPreferences } from "~/merge/contracts";
import { DATA_SOURCE_KIND_LABELS } from "~/merge/kind-labels";

export const Route = createFileRoute("/_authed/datasets")({
  component: DatasetsPage,
});

/** The `dataset` search value selects the page: no value shows the list, and an id shows one dataset. */
function DatasetsPage() {
  const { workspace, workspaceApi } = useWorkspace();
  const { dataset: datasetId } = useSearch({ strict: false });
  const list = useQuery({
    queryKey: ["datasets", workspace.id],
    queryFn: async () => (await workspaceApi<{ datasets: DatasetRecord[] }>("/api/datasets")).datasets,
  });
  const backLink = (
    <Link
      to="/datasets"
      search={(previous) => ({ ...previous, dataset: undefined })}
      className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
      All datasets
    </Link>
  );

  if (datasetId) {
    const dataset = list.data?.find((item) => item.id === datasetId);
    return (
      <>
        <PageHeader title="Datasets" description={`The merged datasets of the workspace ${workspace.name}.`} />
        <PageBody>
          {list.isError ? (
            <p role="alert" className="text-negative">
              {list.error.message}
            </p>
          ) : dataset ? (
            // A new dataset starts again at the first page.
            <DatasetRows key={dataset.id} dataset={dataset} backLink={backLink} />
          ) : list.data ? (
            <div className="space-y-4">
              {backLink}
              <EmptyState title="Dataset not found.">
                The dataset is not in this workspace. Someone deleted it, or the link is not correct.
              </EmptyState>
            </div>
          ) : (
            <p className="text-[13px] text-muted-foreground">Dash reads the dataset.</p>
          )}
        </PageBody>
      </>
    );
  }

  return <DatasetIndex list={list} />;
}

function DatasetRows({ dataset, backLink }: { dataset: DatasetRecord; backLink: ReactNode }) {
  const { workspace, workspaceApi } = useWorkspace();
  const [offset, setOffset] = useState(0);
  const previewQuery = useQuery({
    queryKey: ["dataset-rows", workspace.id, dataset.id, offset],
    queryFn: async () => workspaceApi<DatasetPage>(datasetRowsPath(dataset.id, offset)),
    placeholderData: (previous) => previous,
  });
  const preview: DatasetPreviewState = previewQuery.isError
    ? { status: "error" }
    : previewQuery.data && !previewQuery.isPlaceholderData
      ? { status: "ready", page: previewQuery.data }
      : { status: "loading", page: previewQuery.data };
  return (
    <DatasetDetail
      dataset={dataset}
      backLink={backLink}
      offset={offset}
      onOffset={setOffset}
      onRetry={() => void previewQuery.refetch()}
      preview={preview}
    />
  );
}

function DatasetIndex({ list }: { list: UseQueryResult<DatasetRecord[]> }) {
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
  return (
    <>
      <PageHeader title="Datasets" description={`The merged datasets of the workspace ${workspace.name}.`} />
      <PageBody className="space-y-8">
        <Panel title="All datasets" note="Select a dataset to see its details and its rows.">
          {list.isError ? (
            <p role="alert" className="text-negative">
              {list.error.message}
            </p>
          ) : list.data ? (
            <DatasetList
              datasets={list.data}
              renderLink={(dataset, children) => (
                <Link
                  to="/datasets"
                  search={(previous) => ({ ...previous, dataset: dataset.id })}
                  className="hover:underline"
                >
                  {children}
                </Link>
              )}
            />
          ) : (
            <p className="text-[13px] text-muted-foreground">Dash reads the datasets.</p>
          )}
        </Panel>
        {canEdit ? (
          <div className="page-column">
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
          </div>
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
