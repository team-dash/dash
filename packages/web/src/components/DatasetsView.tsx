import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Columns3, Users } from "lucide-react";
import {
  DATASET_PAGE_SIZE,
  isMergePlan,
  type DatasetPage,
  type DatasetRecord,
  type MergeStep,
  type PublicUser,
} from "@dash/core";
import {
  AccessForm,
  RefreshSettingsForm,
  personName,
  visibilitySummary,
  type DatasetAccessState,
  type DatasetRefreshState,
} from "~/components/dataset-access";
import { MergeQualityPanel } from "~/components/merge-quality-panel";
import { Badge, Button, EmptyState, ICON_STROKE, IconButton } from "~/components/ui";
import { cn } from "~/lib/cn";

export type { DatasetAccessState, DatasetRefreshState } from "~/components/dataset-access";

export interface DatasetPreviewState {
  status: "ready" | "loading" | "error";
  page?: DatasetPage;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return DATE_FORMAT.format(date);
}

function formatCell(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

function countLabel(value: number, one: string, many: string): string {
  return `${formatCount(value)} ${value === 1 ? one : many}`;
}

function numericType(type: string): boolean {
  return /(int|float|double|decimal|numeric|number|real|money)/i.test(type) && !/interval/i.test(type);
}

function joinParts(parts: readonly string[]): string | undefined {
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function sourceNames(dataset: DatasetRecord): string | undefined {
  return joinParts(dataset.provenance.sources.map((source) => source.name));
}

/** The sources with their kinds, for example "Sales (postgres) and Support (mongodb)". */
function sourceSummary(dataset: DatasetRecord): string | undefined {
  return joinParts(dataset.provenance.sources.map((source) => `${source.name} (${source.kind})`));
}

function sourceLabel(role: string): string {
  if (role === "a") return "Source A";
  if (role === "b") return "Source B";
  return role;
}

function stepText(step: MergeStep, index: number): string {
  const name = step.as ?? `Step ${index + 1}`;
  if (step.op === "union") return `${name} stacks ${step.inputs.join(", ")}.`;
  const keys = step.keys.map((key) => `${key.left} = ${key.right}`).join(", ");
  return `${name} joins ${step.left} to ${step.right} on ${keys}.`;
}

/**
 * The labels of one dataset: merged, partial, and who can see it.
 * A dataset of a different workspace than `workspaceId` shows a shared label.
 * The list omits the merged label, because each dataset is a merged dataset.
 */
function DatasetBadges({
  dataset,
  workspaceId,
  merged = true,
}: {
  dataset: DatasetRecord;
  workspaceId: string | undefined;
  merged?: boolean;
}) {
  return (
    <>
      {merged ? <Badge>merged</Badge> : null}
      {dataset.truncated ? <Badge tone="warning">partial</Badge> : null}
      {dataset.visibility.kind === "organization" ? <Badge>organization</Badge> : null}
      {dataset.visibility.kind === "people" ? <Badge>specific people</Badge> : null}
      {workspaceId && dataset.workspaceId !== workspaceId ? <Badge tone="positive">shared with you</Badge> : null}
    </>
  );
}

/** The newest dataset first. Datasets with the same time sort by name. */
function newestFirst(a: DatasetRecord, b: DatasetRecord): number {
  const time = Date.parse(b.createdAt) - Date.parse(a.createdAt);
  return Number.isNaN(time) || time === 0 ? a.name.localeCompare(b.name) : time;
}

/**
 * A list of datasets, the newest first. Each row is one link to the details page.
 * A row shows the name, the labels, the sources, the size, the creator, and the date.
 */
export function DatasetList({
  datasets,
  workspaceId,
  members,
  renderLink,
}: {
  datasets: readonly DatasetRecord[];
  /** The selected workspace. A dataset of a different workspace shows a shared label. */
  workspaceId?: string;
  /** The members give the name of the creator. Without them, a row shows only the date. */
  members?: readonly PublicUser[];
  /**
   * Makes the link that opens one dataset. The route supplies the router link.
   * The link gets the ids of the name and the details for its accessible name and description.
   */
  renderLink: (
    dataset: DatasetRecord,
    children: ReactNode,
    labels: { labelledBy: string; describedBy: string },
  ) => ReactNode;
}) {
  if (datasets.length === 0) {
    return <EmptyState title="No datasets yet.">An import adds a merged dataset to this list.</EmptyState>;
  }
  return (
    <ul className="card card-list overflow-hidden">
      {[...datasets].sort(newestFirst).map((dataset) => {
        const nameId = `dataset-name-${dataset.id}`;
        const metaId = `dataset-meta-${dataset.id}`;
        const sources = sourceSummary(dataset) ?? (dataset.description || undefined);
        return (
          <li key={dataset.id} id={`dataset-row-${dataset.id}`} className="min-w-0">
            {renderLink(
              dataset,
              <span className="flex items-center gap-3 px-4 py-3">
                <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-6">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span id={nameId} className="line-clamp-2 min-w-0 break-words font-medium">
                        {dataset.name}
                      </span>
                      <DatasetBadges dataset={dataset} workspaceId={workspaceId} merged={false} />
                    </span>
                    {sources ? (
                      <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">{sources}</span>
                    ) : null}
                  </span>
                  <span id={metaId} className="tabular shrink-0 text-xs text-muted-foreground sm:text-right">
                    <span className="sm:block sm:text-[13px] sm:text-foreground">
                      {countLabel(dataset.rowCount, "row", "rows")} ·{" "}
                      {countLabel(dataset.schema.length, "column", "columns")}
                    </span>
                    <span className="sm:hidden" aria-hidden="true">
                      {" · "}
                    </span>
                    <span className="sm:mt-0.5 sm:block sm:max-w-56 sm:truncate">
                      {members ? `${personName(members, dataset.createdBy)} · ` : null}
                      <time dateTime={dataset.createdAt}>{formatDate(dataset.createdAt)}</time>
                    </span>
                  </span>
                </span>
                <ChevronRight
                  size={16}
                  strokeWidth={ICON_STROKE}
                  aria-hidden="true"
                  className="shrink-0 text-muted-foreground group-hover:text-foreground group-focus-visible:text-foreground"
                />
              </span>,
              { labelledBy: nameId, describedBy: metaId },
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Fact({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2 lg:col-span-4")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function Provenance({ dataset, members }: { dataset: DatasetRecord; members: readonly PublicUser[] | undefined }) {
  const { provenance } = dataset;
  const spec = provenance.spec;
  return (
    <section aria-label="Provenance" className="card p-4">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] lg:grid-cols-4">
        <Fact label="Prompt" wide>
          {provenance.prompt ?? "No prompt."}
        </Fact>
        {provenance.sources.map((source) => (
          <Fact key={`${source.role}:${source.resource}`} label={sourceLabel(source.role)}>
            {source.name} ({source.kind}) · {source.resource}
          </Fact>
        ))}
        {spec && isMergePlan(spec) ? (
          <Fact label="Steps" wide>
            {spec.steps.map((step, index) => stepText(step, index)).join(" ")}
          </Fact>
        ) : spec ? (
          <>
            <Fact label="Join">{spec.joinType}</Fact>
            <Fact label="Keys">{spec.keys.map((key) => `${key.left} = ${key.right}`).join(", ")}</Fact>
            <Fact label="Dedupe">{spec.dedupe}</Fact>
            <Fact label="Key coercion">{spec.keyCoercion}</Fact>
          </>
        ) : (
          <Fact label="Spec">No spec.</Fact>
        )}
        <Fact label="Created">
          <time dateTime={provenance.createdAt}>{formatTime(provenance.createdAt)}</time>
        </Fact>
        <Fact label="Rows">
          <span className="tabular">{formatCount(dataset.rowCount)}</span>
        </Fact>
        <Fact label="Access" wide>
          {visibilitySummary(dataset, members)}
        </Fact>
      </dl>
      {dataset.truncated ? (
        <p className="mt-3 text-[13px] text-muted-foreground">The merge stopped before the last row.</p>
      ) : null}
    </section>
  );
}

function SchemaList({ dataset, id }: { dataset: DatasetRecord; id: string }) {
  return (
    <section id={id} aria-label="Schema" className="card p-4">
      <ul className="grid gap-2 text-[13px] sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {dataset.schema.map((column) => (
          <li
            key={column.name}
            className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-surface px-3 py-2"
          >
            <span className="min-w-0 truncate font-mono" title={column.name}>
              {column.name}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
              <span className="font-mono">{column.type}</span>
              {column.nullable ? <span>optional</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RowsTable({ page, busy }: { page: DatasetPage; busy: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // A new page starts at its first row.
  useEffect(() => {
    box.current?.scrollTo({ top: 0 });
  }, [page.offset]);
  return (
    // The table fills the height of the window. The rows scroll in the box, and the header stays in view.
    <div
      ref={box}
      aria-busy={busy}
      className={cn("card max-h-[calc(100dvh-13rem)] min-h-80 overflow-auto transition-opacity", busy && "opacity-60")}
    >
      <table className="min-w-full border-separate border-spacing-0 text-left text-[13px]">
        <thead>
          <tr>
            <th
              scope="col"
              className="sticky top-0 left-0 z-20 border-b border-r border-border bg-surface px-3 py-2 text-right text-xs font-medium text-muted-foreground"
            >
              #
            </th>
            {page.schema.map((column) => (
              <th
                key={column.name}
                scope="col"
                className={cn(
                  "sticky top-0 z-10 whitespace-nowrap border-b border-border bg-surface px-3 py-2 text-xs font-medium",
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
            <tr key={page.offset + index} className="group">
              <td className="tabular sticky left-0 border-b border-r border-border bg-card px-3 py-1.5 text-right text-xs text-muted-foreground group-hover:bg-row-hover">
                {page.offset + index + 1}
              </td>
              {page.schema.map((column) => (
                <td
                  key={column.name}
                  className={cn(
                    "max-w-md truncate border-b border-border px-3 py-1.5 group-hover:bg-row-hover",
                    numericType(column.type) && "tabular text-right",
                    row[column.name] == null && "text-muted-foreground",
                  )}
                  title={formatCell(row[column.name])}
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

function Pager({
  offset,
  limit,
  rowCount,
  shown,
  busy,
  onOffset,
}: {
  offset: number;
  limit: number;
  rowCount: number;
  shown: number;
  busy: boolean;
  onOffset: (offset: number) => void;
}) {
  const atStart = offset <= 0;
  const atEnd = offset + shown >= rowCount;
  const pages = Math.max(1, Math.ceil(rowCount / limit));
  const current = Math.min(pages, Math.floor(offset / limit) + 1);
  const last = (pages - 1) * limit;
  return (
    <nav aria-label="Pages" className="flex items-center gap-1">
      <span className="tabular mr-2 text-[13px] text-muted-foreground">
        Page {formatCount(current)} of {formatCount(pages)}
      </span>
      <IconButton label="First page" disabled={busy || atStart} onClick={() => onOffset(0)}>
        <ChevronsLeft size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <IconButton
        label="Previous page"
        disabled={busy || atStart}
        onClick={() => onOffset(Math.max(0, offset - limit))}
      >
        <ChevronLeft size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <IconButton label="Next page" disabled={busy || atEnd} onClick={() => onOffset(offset + limit)}>
        <ChevronRight size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <IconButton label="Last page" disabled={busy || atEnd} onClick={() => onOffset(last)}>
        <ChevronsRight size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </nav>
  );
}

/** The details of one dataset: the provenance, the schema on request, and the rows one page at a time. */
export function DatasetDetail({
  dataset,
  backLink,
  offset,
  onOffset,
  onRetry,
  preview,
  workspaceId,
  access,
  refresh,
}: {
  dataset: DatasetRecord;
  /** The selected workspace. A dataset of a different workspace shows a shared label. */
  workspaceId?: string;
  access?: DatasetAccessState;
  refresh?: DatasetRefreshState;
  /** The link back to the list of datasets. */
  backLink: ReactNode;
  offset: number;
  onOffset: (offset: number) => void;
  onRetry: () => void;
  preview: DatasetPreviewState;
}) {
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const [refreshOpen, setRefreshOpen] = useState(false);
  const schemaId = useId();
  const accessId = useId();
  const refreshId = useId();
  const canChangeAccess = dataset.canManage && access !== undefined;
  const canChangeRefresh = dataset.canManage && refresh !== undefined;
  // While the next page loads, the table keeps the last page, so that the layout does not jump.
  const page = preview.status === "error" ? undefined : preview.page;
  const start = page?.offset ?? offset;
  const shown = page?.rows.length ?? 0;
  const rowCount = page?.rowCount ?? dataset.rowCount;
  const limit = page?.limit ?? DATASET_PAGE_SIZE;
  const busy = preview.status === "loading";
  const range =
    page == null
      ? ""
      : rowCount === 0 || shown === 0
        ? "No rows."
        : `Rows ${formatCount(start + 1)}–${formatCount(start + shown)} of ${formatCount(rowCount)}`;
  const pager = (
    <Pager offset={start} limit={limit} rowCount={rowCount} shown={shown} busy={busy} onOffset={onOffset} />
  );

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        {backLink}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{dataset.name}</h2>
            <DatasetBadges dataset={dataset} workspaceId={workspaceId} />
            {sourceNames(dataset) ? (
              <span className="text-[13px] text-muted-foreground">{sourceNames(dataset)}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canChangeAccess ? (
              <Button
                type="button"
                size="sm"
                aria-expanded={accessOpen}
                aria-controls={accessId}
                onClick={() => setAccessOpen((open) => !open)}
              >
                <Users size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                {accessOpen ? "Hide access" : "Change access"}
              </Button>
            ) : null}
            {canChangeRefresh ? (
              <Button
                type="button"
                size="sm"
                aria-expanded={refreshOpen}
                aria-controls={refreshId}
                onClick={() => setRefreshOpen((open) => !open)}
              >
                {refreshOpen ? "Hide refresh settings" : "Refresh settings"}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              aria-expanded={schemaOpen}
              aria-controls={schemaId}
              onClick={() => setSchemaOpen((open) => !open)}
            >
              <Columns3 size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {schemaOpen ? "Hide schema" : "Show schema"}
              <span className="tabular text-muted-foreground">{dataset.schema.length}</span>
            </Button>
          </div>
        </div>
      </div>
      <Provenance dataset={dataset} members={access?.members} />
      {dataset.quality ? <MergeQualityPanel quality={dataset.quality} saved /> : null}
      {canChangeAccess && accessOpen ? (
        <AccessForm
          // A saved change gives the form the new values.
          key={`${dataset.visibility.kind}:${dataset.visibility.userIds.join(",")}`}
          id={accessId}
          dataset={dataset}
          access={access}
        />
      ) : null}
      {canChangeRefresh && refreshOpen ? (
        <RefreshSettingsForm
          key={String(dataset.autoRefreshOnSourceUpdate)}
          id={refreshId}
          dataset={dataset}
          refresh={refresh}
        />
      ) : null}
      {schemaOpen ? <SchemaList dataset={dataset} id={schemaId} /> : null}
      <section aria-label="Rows" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="tabular text-[13px] text-muted-foreground">{range}</p>
          {page ? pager : null}
        </div>
        {preview.status === "loading" && !page ? (
          <p className="text-[13px] text-muted-foreground">The rows are not ready.</p>
        ) : null}
        {preview.status === "error" ? (
          <div className="space-y-2">
            <p role="alert" className="text-negative">
              The rows did not load. Try again.
            </p>
            <Button type="button" size="sm" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : null}
        {page && page.rows.length > 0 ? <RowsTable page={page} busy={busy} /> : null}
        {page && page.rows.length > 0 ? <div className="flex justify-end">{pager}</div> : null}
      </section>
    </div>
  );
}
