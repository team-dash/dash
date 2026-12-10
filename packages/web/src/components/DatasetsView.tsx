import { useState } from "react";
import {
  DATASET_PAGE_SIZE,
  type DatasetPage,
  type DatasetRecord,
  type DatasetVisibility,
  type DatasetVisibilityKind,
  type PublicUser,
} from "@dash/core";
import { Select, type SelectOption } from "~/components/Select";
import { Badge, Button, CheckRow, EmptyState } from "~/components/ui";
import { cn } from "~/lib/cn";

export interface DatasetPreviewState {
  status: "ready" | "loading" | "error";
  page?: DatasetPage;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function formatCell(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function numericType(type: string): boolean {
  return /(int|float|double|decimal|numeric|number|real|money)/i.test(type) && !/interval/i.test(type);
}

function PreviewTable({ page }: { page: DatasetPage }) {
  return (
    <div className="overflow-auto rounded-md border border-border">
      <table className="min-w-full border-separate border-spacing-0 text-left text-[13px]">
        <thead>
          <tr>
            {page.schema.map((column) => (
              <th
                key={column.name}
                scope="col"
                className={cn(
                  "sticky top-0 border-b border-border bg-background px-3 py-2 font-medium",
                  numericType(column.type) && "text-right",
                )}
              >
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {page.rows.map((row, index) => (
            <tr key={index} className="border-b border-border">
              {page.schema.map((column) => (
                <td
                  key={column.name}
                  className={cn("px-3 py-2 align-top", numericType(column.type) && "tabular text-right")}
                >
                  {formatCell(row[column.name])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Provenance({ dataset }: { dataset: DatasetRecord }) {
  const { provenance } = dataset;
  const spec = provenance.spec;
  const [sourceA, sourceB] = provenance.sources;
  return (
    <section aria-label="Provenance">
      <h3 className="panel-title">Provenance</h3>
      <dl className="mt-3 grid gap-3 text-[13px] sm:grid-cols-2">
        <div className="sm:col-span-2">
          <dt className="text-muted-foreground">Prompt</dt>
          <dd>{provenance.prompt ?? "No prompt."}</dd>
        </div>
        {spec ? (
          <>
            <div>
              <dt className="text-muted-foreground">Join</dt>
              <dd>{spec.joinType}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Keys</dt>
              <dd>{spec.keys.map((key) => `${key.left} = ${key.right}`).join(", ")}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Dedupe</dt>
              <dd>{spec.dedupe}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Key coercion</dt>
              <dd>{spec.keyCoercion}</dd>
            </div>
          </>
        ) : (
          <div className="sm:col-span-2">
            <dt className="text-muted-foreground">Spec</dt>
            <dd>No spec.</dd>
          </div>
        )}
        {sourceA && sourceB ? (
          <>
            <div>
              <dt className="text-muted-foreground">Source A</dt>
              <dd>
                {sourceA.name} ({sourceA.kind}) · {sourceA.resource}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Source B</dt>
              <dd>
                {sourceB.name} ({sourceB.kind}) · {sourceB.resource}
              </dd>
            </div>
          </>
        ) : null}
        <div>
          <dt className="text-muted-foreground">Created</dt>
          <dd>
            <time dateTime={provenance.createdAt}>{formatTime(provenance.createdAt)}</time>
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Rows</dt>
          <dd className="tabular">{dataset.rowCount}</dd>
        </div>
      </dl>
      {dataset.truncated ? (
        <p className="mt-3 text-[13px] text-muted-foreground">The merge stopped before the last row.</p>
      ) : null}
      <p className="mt-4 text-[13px] font-medium">Schema</p>
      <ul className="mt-2 space-y-1 text-[13px] text-muted-foreground">
        {dataset.schema.map((column) => (
          <li key={column.name}>
            {column.name} · {column.type}
            {column.nullable ? " · optional" : ""}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The state of one visibility save. */
export interface DatasetAccessState {
  /** The organization members. The list is undefined until it loads. */
  members?: readonly PublicUser[];
  saving: boolean;
  error?: string;
  onSave: (id: string, visibility: DatasetVisibility) => void;
}

const VISIBILITY_OPTIONS: SelectOption<DatasetVisibilityKind>[] = [
  { value: "workspace", label: "Workspace", description: "Each person with access to the owner workspace." },
  { value: "organization", label: "Entire organization", description: "Each person in the organization." },
  { value: "people", label: "Specific people", description: "Only you and the people that you select." },
];

function personName(members: readonly PublicUser[] | undefined, id: string): string {
  return members?.find((member) => member.id === id)?.name ?? "A removed person";
}

/** One line that tells who can see the dataset. */
export function visibilitySummary(dataset: DatasetRecord, members?: readonly PublicUser[]): string {
  const { visibility } = dataset;
  if (visibility.kind === "organization") return "Each person in the organization can see this dataset.";
  if (visibility.kind === "workspace") return "Each person with access to the owner workspace can see this dataset.";
  const creator = personName(members, dataset.createdBy);
  if (visibility.userIds.length === 0) return `Only ${creator} and the workspace managers can see this dataset.`;
  const names = visibility.userIds.map((id) => personName(members, id)).join(", ");
  return `Only ${creator}, ${names}, and the workspace managers can see this dataset.`;
}

function VisibilityBadge({ dataset, workspaceId }: { dataset: DatasetRecord; workspaceId: string | undefined }) {
  return (
    <>
      {dataset.visibility.kind === "organization" ? <Badge>organization</Badge> : null}
      {dataset.visibility.kind === "people" ? <Badge>specific people</Badge> : null}
      {workspaceId && dataset.workspaceId !== workspaceId ? <Badge tone="positive">shared with you</Badge> : null}
    </>
  );
}

function AccessForm({ dataset, access }: { dataset: DatasetRecord; access: DatasetAccessState }) {
  const [kind, setKind] = useState<DatasetVisibilityKind>(dataset.visibility.kind);
  const [userIds, setUserIds] = useState<string[]>(dataset.visibility.userIds);
  const people = (access.members ?? []).filter((member) => member.id !== dataset.createdBy);
  const toggle = (id: string, checked: boolean) =>
    setUserIds((current) => (checked ? [...current, id] : current.filter((item) => item !== id)));
  return (
    <div className="mt-3 space-y-3">
      <label className="block">
        <span className="field-label">Who can see this dataset</span>
        <Select value={kind} options={VISIBILITY_OPTIONS} onValueChange={setKind} aria-label="Dataset visibility" />
      </label>
      {kind === "people" ? (
        <fieldset className="space-y-2">
          <legend className="field-label">People</legend>
          {access.members === undefined ? (
            <p className="text-[13px] text-muted-foreground">The list of people is not ready.</p>
          ) : people.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">The organization has no other people.</p>
          ) : (
            people.map((member) => (
              <CheckRow
                key={member.id}
                checked={userIds.includes(member.id)}
                onChange={(event) => toggle(member.id, event.currentTarget.checked)}
              >
                {member.name} <span className="text-muted-foreground">· {member.email}</span>
              </CheckRow>
            ))
          )}
        </fieldset>
      ) : null}
      {access.error ? (
        <p role="alert" className="text-negative">
          {access.error}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="primary"
        disabled={access.saving}
        onClick={() => access.onSave(dataset.id, { kind, userIds: kind === "people" ? userIds : [] })}
      >
        {access.saving ? "Please wait…" : "Save access"}
      </Button>
    </div>
  );
}

function Access({ dataset, access }: { dataset: DatasetRecord; access: DatasetAccessState | undefined }) {
  return (
    <section aria-label="Access">
      <h3 className="panel-title">Access</h3>
      <p className="mt-2 text-[13px] text-muted-foreground">{visibilitySummary(dataset, access?.members)}</p>
      {dataset.canManage && access ? (
        <AccessForm
          key={`${dataset.id}:${dataset.visibility.kind}:${dataset.visibility.userIds.join(",")}`}
          dataset={dataset}
          access={access}
        />
      ) : null}
    </section>
  );
}

export function DatasetsView({
  datasets,
  selectedId,
  onSelect,
  offset,
  onOffset,
  onRetry,
  preview,
  workspaceId,
  access,
}: {
  datasets: readonly DatasetRecord[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  offset: number;
  onOffset: (offset: number) => void;
  onRetry: () => void;
  preview: DatasetPreviewState;
  /** The selected workspace. A dataset of a different workspace shows a shared label. */
  workspaceId?: string;
  access?: DatasetAccessState;
}) {
  if (datasets.length === 0) {
    return (
      <EmptyState title="No datasets yet.">An import adds a merged dataset to this list.</EmptyState>
    );
  }
  const selected = datasets.find((dataset) => dataset.id === selectedId);
  const page = preview.status === "ready" ? preview.page : undefined;
  const shown = page?.rows.length ?? 0;
  const rowCount = page?.rowCount ?? selected?.rowCount ?? 0;
  const busy = preview.status === "loading";
  const atStart = offset <= 0;
  const atEnd = !page || offset + shown >= rowCount;
  const range =
    page == null
      ? ""
      : rowCount === 0 || shown === 0
        ? "No rows."
        : `Rows ${offset + 1}–${offset + shown} of ${rowCount}`;

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
      <div role="tablist" aria-label="Datasets" className="space-y-2">
        {datasets.map((dataset) => {
          const active = dataset.id === selected?.id;
          return (
            <button
              key={dataset.id}
              type="button"
              role="tab"
              id={`dataset-tab-${dataset.id}`}
              aria-selected={active}
              aria-controls="dataset-panel"
              onClick={() => onSelect(dataset.id)}
              className={cn("card w-full p-3 text-left", active && "bg-row-hover")}
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{dataset.name}</span>
                <Badge>merged</Badge>
                {dataset.truncated ? <Badge tone="warning">partial</Badge> : null}
                <VisibilityBadge dataset={dataset} workspaceId={workspaceId} />
              </span>
              {dataset.provenance.sources.length === 2 ? (
                <span className="mt-1 block text-[13px] text-muted-foreground">
                  {dataset.provenance.sources[0]?.name} and {dataset.provenance.sources[1]?.name}
                </span>
              ) : null}
              <span className="tabular mt-2 block text-xs text-muted-foreground">{dataset.rowCount} rows</span>
            </button>
          );
        })}
      </div>
      {selected ? (
        <div role="tabpanel" id="dataset-panel" aria-labelledby={`dataset-tab-${selected.id}`} className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{selected.name}</h2>
            <Badge>merged</Badge>
            {selected.truncated ? <Badge tone="warning">partial</Badge> : null}
            <VisibilityBadge dataset={selected} workspaceId={workspaceId} />
          </div>
          <Access dataset={selected} access={access} />
          <Provenance dataset={selected} />
          <section aria-label="Preview" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="panel-title">Preview</h3>
              {range ? <p className="tabular text-[13px] text-muted-foreground">{range}</p> : null}
            </div>
            {preview.status === "loading" ? (
              <p className="text-[13px] text-muted-foreground">The preview is not ready.</p>
            ) : null}
            {preview.status === "error" ? (
              <div className="space-y-2">
                <p role="alert" className="text-negative">
                  The preview failed. Try the page again.
                </p>
                <Button type="button" size="sm" onClick={onRetry}>
                  Try again
                </Button>
              </div>
            ) : null}
            {page && page.rows.length > 0 ? <PreviewTable page={page} /> : null}
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy || atStart}
                onClick={() => onOffset(Math.max(0, offset - DATASET_PAGE_SIZE))}
              >
                Previous page
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || atEnd}
                onClick={() => onOffset(offset + (page?.limit ?? DATASET_PAGE_SIZE))}
              >
                Next page
              </Button>
            </div>
          </section>
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">Select a dataset.</p>
      )}
    </div>
  );
}
