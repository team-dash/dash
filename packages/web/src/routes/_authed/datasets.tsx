import { useState } from "react";
import { createFileRoute, useSearch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { DatasetPage, DatasetRecord } from "@dash/core";
import { DatasetsView, type DatasetPreviewState } from "~/components/DatasetsView";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { datasetRowsPath } from "~/lib/dataset-rows";

export const Route = createFileRoute("/_authed/datasets")({
  component: DatasetsPage,
});

function DatasetsPage() {
  const { workspace, workspaceApi } = useWorkspace();
  const { dataset: linkedId } = useSearch({ strict: false });
  const [selectedId, setSelectedId] = useState<string | undefined>(linkedId);
  const [offset, setOffset] = useState(0);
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
  const preview: DatasetPreviewState = previewQuery.isError
    ? { status: "error" }
    : previewQuery.data
      ? { status: "ready", page: previewQuery.data }
      : { status: "loading" };

  return (
    <>
      <PageHeader title="Datasets" description={`The merged datasets of the workspace ${workspace.name}.`} />
      <PageBody className="space-y-6">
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
            }}
            offset={offset}
            onOffset={setOffset}
            onRetry={() => void previewQuery.refetch()}
            preview={preview}
          />
        ) : null}
      </PageBody>
    </>
  );
}
