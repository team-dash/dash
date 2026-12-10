import { useState, type ReactNode } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type { DatasetPage, DatasetRecord } from "@dash/core";
import { DatasetDetail, DatasetList, type DatasetPreviewState } from "~/components/DatasetsView";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { EmptyState, ICON_STROKE, Panel } from "~/components/ui";
import { datasetRowsPath } from "~/lib/dataset-rows";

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
  return (
    <>
      <PageHeader title="Datasets" description={`The merged datasets of the workspace ${workspace.name}.`} />
      <PageBody>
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
      </PageBody>
    </>
  );
}
