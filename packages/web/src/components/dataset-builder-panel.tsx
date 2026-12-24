import type { AdapterSchema, DataSourceRecord, DatasetImportSummary, MergeQuality } from "@dash/core";
import { useQuery, useQueryClient, useQueries } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { DatasetBuilder, type BuilderPreview, type BuilderSuggestion } from "~/components/dataset-builder";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { ApiError } from "~/lib/api";
import {
  buildMergeDraft,
  initialBuilderState,
  resourceId,
  type BuilderState,
  type DraftSource,
  type DraftStep,
} from "~/lib/dataset-build";

interface SuggestResponse {
  suggestions: BuilderSuggestion[];
}

function columnsForResource(schema: AdapterSchema | undefined, resource: string): string[] {
  const match = schema?.resources.find((item) => resourceId(item) === resource);
  return match?.columns.map((column) => column.name) ?? [];
}

function sourcePair(sources: readonly DraftSource[], step: DraftStep) {
  if (step.op !== "join") return null;
  const left = sources.find((source) => source.alias === step.left);
  const right = sources.find((source) => source.alias === step.right);
  if (!left?.dataSourceId || !left.resource || !right?.dataSourceId || !right.resource) return null;
  return {
    left: { dataSourceId: left.dataSourceId, resource: left.resource },
    right: { dataSourceId: right.dataSourceId, resource: right.resource },
  };
}

function messageOf(cause: unknown): string {
  if (cause instanceof ApiError || cause instanceof Error) return cause.message;
  return "Dash could not finish the request.";
}

/** The dataset builder for the Datasets page. Save uses the dataset import. */
export function DatasetBuilderPanel({ onClose }: { onClose: () => void }) {
  const { workspace, workspaceApi } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [state, setState] = useState<BuilderState>(initialBuilderState);
  const [preview, setPreview] = useState<BuilderPreview | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState<"preview" | "save" | null>(null);
  const canSave = workspace.role !== "viewer";

  const sourcesQuery = useQuery({
    queryKey: ["data-sources", workspace.id, "builder"],
    queryFn: async () => (await workspaceApi<{ dataSources: DataSourceRecord[] }>("/api/data-sources")).dataSources,
  });

  const schemaQueries = useQueries({
    queries: state.sources.map((source) => ({
      queryKey: ["data-source-schema", workspace.id, source.dataSourceId],
      enabled: Boolean(source.dataSourceId),
      queryFn: async () =>
        (await workspaceApi<{ schema: AdapterSchema }>(`/api/data-sources/${encodeURIComponent(source.dataSourceId)}/schema`)).schema,
    })),
  });

  const view: BuilderState = {
    ...state,
    sources: state.sources.map((source, index) => ({
      ...source,
      columns: columnsForResource(schemaQueries[index]?.data, source.resource),
    })),
  };

  const suggestionQueries = useQueries({
    queries: view.steps.map((step) => {
      const pair = sourcePair(view.sources, step);
      return {
        queryKey: ["suggest-keys", pair],
        enabled: pair !== null,
        queryFn: async () => workspaceApi<SuggestResponse>("/api/datasets/suggest-keys", { method: "POST", body: JSON.stringify(pair) }),
      };
    }),
  });

  const resourcesBySource: Record<string, { id: string; label: string }[]> = {};
  view.sources.forEach((source, index) => {
    const schema = schemaQueries[index]?.data;
    if (!source.dataSourceId || !schema || resourcesBySource[source.dataSourceId]) return;
    resourcesBySource[source.dataSourceId] = schema.resources.map((resource) => {
      const id = resourceId(resource);
      return { id, label: id };
    });
  });

  const suggestions = view.steps.map((step, index) => (step.op === "join" ? suggestionQueries[index]?.data?.suggestions ?? [] : []));
  const pendingAliases = view.sources
    .filter((source, index) => Boolean(source.dataSourceId) && schemaQueries[index]?.isPending)
    .map((source) => source.alias);

  function change(next: BuilderState) {
    setState(next);
    setPreview(null);
    setPreviewError("");
    setSaveError("");
  }

  async function runPreview() {
    const draft = buildMergeDraft(view.sources, view.steps);
    if (!draft.ok) {
      setPreviewError(draft.message);
      setPreview(null);
      return;
    }
    setBusy("preview");
    setPreviewError("");
    try {
      const result = await workspaceApi<{ preview: BuilderPreview & { quality: MergeQuality } }>("/api/datasets/preview", {
        method: "POST",
        body: JSON.stringify({ spec: draft.spec }),
      });
      setPreview(result.preview);
      setState((current) => ({ ...current, acknowledge: false, overwrite: false }));
    } catch (cause) {
      setPreview(null);
      setPreviewError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  }

  async function runSave() {
    const draft = buildMergeDraft(view.sources, view.steps);
    if (!draft.ok) {
      setSaveError(draft.message);
      return;
    }
    setBusy("save");
    setSaveError("");
    try {
      const result = await workspaceApi<{ summary: DatasetImportSummary }>("/api/datasets/build", {
        method: "POST",
        body: JSON.stringify({
          name: state.name,
          spec: draft.spec,
          acknowledgeGuard: state.acknowledge,
          overwrite: state.overwrite,
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ["datasets", workspace.id] });
      onClose();
      await navigate({ to: "/datasets", search: (previous) => ({ ...previous, dataset: result.summary.id }) });
    } catch (cause) {
      setSaveError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Build a dataset" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="panel-title">Build a dataset</h2>
          <p className="panel-note">Pick two or more sources. Choose join or union for each step. Then preview the rows.</p>
        </div>
        <button type="button" className="text-[13px] text-muted-foreground hover:text-foreground" onClick={onClose}>
          Close
        </button>
      </div>
      {sourcesQuery.isError ? (
        <p role="alert" className="text-[13px] text-negative">
          {messageOf(sourcesQuery.error)}
        </p>
      ) : null}
      {sourcesQuery.data && sourcesQuery.data.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">Connect a data source before you build a dataset.</p>
      ) : null}
      <DatasetBuilder
        state={view}
        dataSources={sourcesQuery.data ?? []}
        resourcesBySource={resourcesBySource}
        pendingAliases={pendingAliases}
        suggestions={suggestions}
        preview={preview}
        previewError={previewError}
        saveError={saveError}
        busy={busy}
        canSave={canSave}
        onChange={change}
        onName={(name) => setState((current) => ({ ...current, name }))}
        onAcknowledge={(acknowledge) => setState((current) => ({ ...current, acknowledge }))}
        onOverwrite={(overwrite) => setState((current) => ({ ...current, overwrite }))}
        onPreview={() => void runPreview()}
        onSave={() => void runSave()}
      />
    </section>
  );
}
