import { useState, type ReactNode } from "react";
import { createFileRoute, Link, useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import type { DatasetPage, DatasetRecord, DatasetVisibility, PublicUser } from "@dash/core";
import { DatasetBuilderPanel } from "~/components/dataset-builder-panel";
import {
  DatasetDetail,
  DatasetList,
  type DatasetAccessState,
  type DatasetPreviewState,
  type DatasetRefreshState,
} from "~/components/DatasetsView";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Button, EmptyState, ICON_STROKE, Panel } from "~/components/ui";
import { api } from "~/lib/api";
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
        <PageHeader
          title="Datasets"
          description={`The merged datasets of the workspace ${workspace.name}, and the datasets that other people share with you.`}
        />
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
  const queryClient = useQueryClient();
  const [offset, setOffset] = useState(0);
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
  const saveRefresh = useMutation({
    mutationFn: async (input: { id: string; autoRefreshOnSourceUpdate: boolean }) =>
      workspaceApi<{ ok: true } | { ok: false; message: string }>("/api/refresh/dataset-settings", {
        method: "POST",
        body: JSON.stringify({ datasetId: input.id, autoRefreshOnSourceUpdate: input.autoRefreshOnSourceUpdate }),
      }),
    onSuccess: (result) => {
      if (result.ok) void queryClient.invalidateQueries({ queryKey: ["datasets", workspace.id] });
    },
  });
  const refresh: DatasetRefreshState = {
    saving: saveRefresh.isPending,
    ...(saveRefresh.isError
      ? { error: saveRefresh.error instanceof Error ? saveRefresh.error.message : "Dash could not save the refresh settings." }
      : saveRefresh.data && !saveRefresh.data.ok
        ? { error: saveRefresh.data.message }
        : {}),
    onSave: (id, autoRefreshOnSourceUpdate) => saveRefresh.mutate({ id, autoRefreshOnSourceUpdate }),
  };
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
      workspaceId={workspace.id}
      access={access}
      refresh={refresh}
    />
  );
}

function DatasetIndex({ list }: { list: UseQueryResult<DatasetRecord[]> }) {
  const { workspace } = useWorkspace();
  const [builderOpen, setBuilderOpen] = useState(false);
  // The members give the name of the person who created each dataset.
  const members = useQuery({
    queryKey: ["members"],
    queryFn: async () => (await api<{ members: PublicUser[] }>("/api/members")).members,
  });
  const canBuild = workspace.role !== "viewer";
  return (
    <>
      <PageHeader
        title="Datasets"
        description={`The merged datasets of the workspace ${workspace.name}, and the datasets that other people share with you.`}
        actions={
          canBuild ? (
            <Button type="button" variant="primary" onClick={() => setBuilderOpen((open) => !open)}>
              {builderOpen ? "Close builder" : "Build dataset"}
            </Button>
          ) : null
        }
      />
      <PageBody column="wide">
        {builderOpen && canBuild ? <DatasetBuilderPanel onClose={() => setBuilderOpen(false)} /> : null}
        <Panel
          title="All datasets"
          note="Select a dataset to see its details and its rows."
          actions={
            list.data && list.data.length > 0 ? (
              <span className="tabular text-[13px] text-muted-foreground">
                {list.data.length} {list.data.length === 1 ? "dataset" : "datasets"}
              </span>
            ) : null
          }
        >
          {list.isError ? (
            <p role="alert" className="text-negative">
              {list.error.message}
            </p>
          ) : list.data ? (
            <DatasetList
              datasets={list.data}
              workspaceId={workspace.id}
              {...(members.data ? { members: members.data } : {})}
              renderLink={(dataset, children, labels) => (
                <Link
                  to="/datasets"
                  search={(previous) => ({ ...previous, dataset: dataset.id })}
                  aria-labelledby={labels.labelledBy}
                  aria-describedby={labels.describedBy}
                  className="group block hover:bg-row-hover focus-visible:-outline-offset-2"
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
