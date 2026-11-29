import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { DataSourceRecord, DatasetRecord, ExportMode, ExportPreference, ExportProgress, ExportReport } from "@dash/core";
import { resolveTargetName } from "@dash/export/names";
import { exportSupport } from "@dash/export/support";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select } from "~/components/Select";
import { Badge, Button, Card, CheckRow, EmptyState, Field, TextInput } from "~/components/ui";
import { api } from "~/lib/api";

export const Route = createFileRoute("/_authed/datasets")({
  component: DatasetsPage,
});

const MODES: { value: ExportMode; label: string; description: string }[] = [
  { value: "create", label: "Create", description: "Fail when the destination already exists." },
  { value: "append", label: "Append", description: "Add rows when the columns match." },
  { value: "replace", label: "Replace", description: "Delete the existing rows, then write the dataset." },
];

function DatasetsPage() {
  const { workspace, workspaceApi } = useWorkspace();
  const canExport = workspace.role !== "viewer";
  const datasets = useQuery({
    queryKey: ["datasets", workspace.id],
    queryFn: async () => (await workspaceApi<{ datasets: DatasetRecord[] }>("/api/datasets")).datasets,
  });
  const sources = useQuery({
    queryKey: ["data-sources"],
    queryFn: async () => (await api<{ dataSources: DataSourceRecord[] }>("/api/data-sources")).dataSources,
  });
  const preference = useQuery({
    queryKey: ["export-preference"],
    queryFn: async () => (await api<{ preference: ExportPreference | null }>("/api/users/export-preference")).preference,
  });
  const [selectedId, setSelectedId] = useState<string>();
  const selected = datasets.data?.find((dataset) => dataset.id === selectedId) ?? datasets.data?.[0];

  return (
    <>
      <PageHeader
        title="Datasets"
        description={`Export a dataset from the workspace ${workspace.name}.`}
      />
      <PageBody column="wide" className="space-y-8">
        {datasets.isLoading ? <p className="text-muted-foreground">Loading datasets…</p> : null}
        {datasets.isError ? (
          <p className="text-negative">{datasets.error instanceof Error ? datasets.error.message : "Could not load datasets."}</p>
        ) : null}
        {datasets.data && datasets.data.length === 0 ? (
          <EmptyState title="No datasets">A merged dataset appears in this list.</EmptyState>
        ) : null}
        {datasets.data && datasets.data.length > 0 && selected ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <Card className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="px-4 py-3 font-medium">Name</th>
                    <th className="px-4 py-3 font-medium">Columns</th>
                    <th className="px-4 py-3 font-medium">Rows</th>
                    <th className="px-4 py-3 font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {datasets.data.map((dataset) => {
                    const active = dataset.id === selected.id;
                    return (
                      <tr key={dataset.id} className={active ? "bg-accent" : undefined}>
                        <td className="px-4 py-3">
                          <button type="button" className="font-medium" onClick={() => setSelectedId(dataset.id)}>
                            {dataset.name}
                          </button>
                          {dataset.description ? (
                            <div className="text-[13px] text-muted-foreground">{dataset.description}</div>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 tabular-nums">{dataset.columns.length}</td>
                        <td className="px-4 py-3 tabular-nums">{dataset.rows.length}</td>
                        <td className="px-4 py-3 text-muted-foreground">{dataset.updatedAt.slice(0, 10)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
            {canExport ? (
              <ExportForm
                dataset={selected}
                sources={sources.data ?? []}
                preference={preference.data ?? null}
                exportApi={workspaceApi}
              />
            ) : (
              <p className="text-muted-foreground">You have viewer access, so you cannot export a dataset.</p>
            )}
          </div>
        ) : null}
      </PageBody>
    </>
  );
}

function ExportForm({
  dataset,
  sources,
  preference,
  exportApi,
}: {
  dataset: DatasetRecord;
  sources: DataSourceRecord[];
  preference: ExportPreference | null;
  exportApi: typeof api;
}) {
  const [dataSourceId, setDataSourceId] = useState<string>();
  const [targetName, setTargetName] = useState<string>();
  const [namespace, setNamespace] = useState<string>();
  const [mode, setMode] = useState<ExportMode>("create");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [progress, setProgress] = useState<ExportProgress[]>([]);
  const sourceId = dataSourceId ?? preference?.dataSourceId ?? "";
  const source = sources.find((item) => item.id === sourceId);
  const support = source ? exportSupport(source.kind) : undefined;
  const resolved = defaultTarget(preference, dataset.name);
  const name = targetName ?? resolved.name;
  const schema = namespace ?? resolved.namespace ?? "";
  const exportDataset = useMutation({
    mutationFn: async () => {
      setProgress([]);
      return exportApi<ExportReport>(`/api/datasets/${dataset.id}/export`, {
        method: "POST",
        body: JSON.stringify({
          ...(sourceId ? { dataSourceId: sourceId } : {}),
          targetName: name,
          ...(schema ? { namespace: schema } : {}),
          mode,
          confirmReplace,
        }),
      });
    },
    onSuccess: (payload) => setProgress(payload.progress),
  });
  const blocked = !support?.supported || (mode === "replace" && !confirmReplace) || !sourceId || !name;
  const objectLabel = support?.object === "collection" ? "Collection" : "Table";
  const schemaLabel = source?.kind === "bigquery" ? "Dataset" : support?.object === "collection" ? "Database" : "Schema";

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="font-medium">Export {dataset.name}</h2>
        <p className="text-[13px] text-muted-foreground">Choose a destination. Replace asks you to confirm.</p>
      </div>
      <Field label="Destination">
        <Select
          aria-label="Destination"
          value={sourceId}
          placeholder="Select a data source"
          onValueChange={(value) => {
            setDataSourceId(value);
            setConfirmReplace(false);
          }}
          options={sources.map((item) => {
            const itemSupport = exportSupport(item.kind);
            return {
              value: item.id,
              label: item.name,
              description: itemSupport.supported ? item.kind : itemSupport.reason,
              disabled: !itemSupport.supported,
            };
          })}
        />
      </Field>
      {support && !support.supported ? <p className="text-negative">{support.reason}</p> : null}
      <Field label={objectLabel}>
        <TextInput value={name} onChange={(event) => setTargetName(event.target.value)} />
      </Field>
      <Field label={schemaLabel} hint="Leave this empty to use the connection default.">
        <TextInput value={schema} onChange={(event) => setNamespace(event.target.value)} />
      </Field>
      <Field label="Mode">
        <Select<ExportMode>
          aria-label="Mode"
          value={mode}
          onValueChange={(value) => {
            setMode(value);
            setConfirmReplace(false);
            setProgress([]);
            exportDataset.reset();
          }}
          options={MODES}
        />
      </Field>
      {mode === "replace" ? (
        <CheckRow checked={confirmReplace} onChange={(event) => setConfirmReplace(event.target.checked)}>
          Delete the existing rows in this destination.
        </CheckRow>
      ) : null}
      {exportDataset.isError ? (
        <p className="text-negative">
          {exportDataset.error instanceof Error ? exportDataset.error.message : "The export failed."}
        </p>
      ) : null}
      {exportDataset.isSuccess ? (
        <p className="text-positive">
          Dash wrote {exportDataset.data.rowsWritten} rows to {exportDataset.data.table}.
        </p>
      ) : null}
      {progress.length > 0 ? (
        <ol className="space-y-1 text-[13px] text-muted-foreground">
          {progress.map((event, index) => (
            <li key={`${event.phase}-${index}`}>
              <Badge>{event.phase}</Badge> {event.message}
            </li>
          ))}
        </ol>
      ) : null}
      <Button
        variant="primary"
        type="button"
        disabled={blocked || exportDataset.isPending}
        onClick={() => exportDataset.mutate()}
      >
        {exportDataset.isPending ? "Dash writes the rows." : "Export"}
      </Button>
    </Card>
  );
}

function defaultTarget(preference: ExportPreference | null, datasetName: string): { name: string; namespace?: string } {
  try {
    return resolveTargetName(preference?.targetName ?? "{name}", datasetName);
  } catch {
    return { name: "dataset" };
  }
}
