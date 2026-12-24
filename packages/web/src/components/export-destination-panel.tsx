import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DataSourceRecord, ExportPreference } from "@dash/core";
import { exportSupport } from "@dash/export/support";
import { api } from "~/lib/api";
import { Select } from "~/components/Select";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Button, Card, Field, Panel, TextInput } from "~/components/ui";

/** The path of the export destination of one workspace. */
export function exportPreferencePath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/export-preference`;
}

/**
 * The export destination of the current workspace. Each member of the workspace uses it.
 * The owner of a personal workspace or an organization admin changes it.
 */
export function ExportDestinationPanel() {
  const { workspace, workspaceApi } = useWorkspace();
  const canManage = workspace.canManage;
  const queryClient = useQueryClient();
  const queryKey = ["export-preference", workspace.id];
  const preference = useQuery({
    queryKey,
    queryFn: async () =>
      (await api<{ preference: ExportPreference | null }>(exportPreferencePath(workspace.id))).preference,
  });
  const sources = useQuery({
    queryKey: ["data-sources", workspace.id],
    queryFn: async () => (await workspaceApi<{ dataSources: DataSourceRecord[] }>("/api/data-sources")).dataSources,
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
      api(exportPreferencePath(workspace.id), { method: "PUT", body: JSON.stringify(next) }),
    onMutate: () => setMessage(null),
    onSuccess: async () => {
      setMessage("Dash saved the export destination.");
      setDataSourceId(undefined);
      setTargetName(undefined);
      await queryClient.invalidateQueries({ queryKey });
    },
  });

  return (
    <Panel
      title="Export destination"
      note={
        canManage
          ? `Each member of the workspace ${workspace.name} exports datasets to this data source.`
          : `Each member of the workspace ${workspace.name} exports datasets to this data source. ${
              workspace.kind === "personal"
                ? "Only the owner of the workspace can change it."
                : "Only an organization admin can change it."
            }`
      }
    >
      <Card className="space-y-4 p-5">
        {preference.isError ? (
          <p role="alert" className="text-negative">
            Dash could not read the export destination.
          </p>
        ) : null}
        <Field label="Data source">
          <Select
            aria-label="Export data source"
            value={sourceId}
            placeholder="Select a data source"
            onValueChange={setDataSourceId}
            disabled={!canManage}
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
          <TextInput value={pattern} onChange={(event) => setTargetName(event.target.value)} disabled={!canManage} />
        </Field>
        {message ? <p className="text-positive">{message}</p> : null}
        {save.isError ? (
          <p role="alert" className="text-negative">
            {save.error instanceof Error ? save.error.message : "Dash could not save the export destination."}
          </p>
        ) : null}
        {canManage ? (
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
              {save.isPending ? "Please wait…" : "Save destination"}
            </Button>
            <Button type="button" disabled={!current || save.isPending} onClick={() => save.mutate(null)}>
              Clear destination
            </Button>
          </div>
        ) : null}
      </Card>
    </Panel>
  );
}
