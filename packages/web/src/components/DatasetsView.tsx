import { DATASET_PAGE_SIZE, type DatasetPage, type DatasetRecord } from "@dash/core";
import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { Badge, Button, EmptyState, ICON_STROKE, IconButton } from "~/components/ui";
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

function DatasetDialog({
  dataset,
  onClose,
  children,
}: {
  dataset: DatasetRecord;
  onClose: () => void;
  children: ReactNode;
}) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [sourceA, sourceB] = dataset.provenance.sources;

  // Escape closes the dialog. When the dialog closes, the focus returns to the tile.
  useEffect(() => {
    const tile = document.getElementById(`dataset-tile-${dataset.id}`);
    panelRef.current?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onCloseRef.current();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (tile instanceof HTMLElement && tile.isConnected) tile.focus();
    };
  }, [dataset.id]);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-backdrop p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        id="dataset-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className="max-h-[90dvh] w-full max-w-4xl space-y-6 overflow-y-auto rounded-lg border border-border bg-background p-6 shadow-dialog outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={headingId} className="text-base font-semibold">
                {dataset.name}
              </h2>
              <Badge>merged</Badge>
              {dataset.truncated ? <Badge tone="warning">partial</Badge> : null}
            </div>
            {sourceA && sourceB ? (
              <p className="mt-1 text-[13px] text-muted-foreground">
                {sourceA.name} and {sourceB.name}
              </p>
            ) : null}
            <p className="tabular mt-2 text-xs text-muted-foreground">{dataset.rowCount} rows</p>
          </div>
          <IconButton label="Close" onClick={onClose}>
            <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
        {children}
      </div>
    </div>
  );
}

function openTileFromKey(event: ReactKeyboardEvent<HTMLButtonElement>, open: () => void) {
  if (event.key !== "Enter" && event.key !== " ") return;
  // A button also runs its click for these keys. Stop that click here.
  event.preventDefault();
  open();
}

export function DatasetsView({
  datasets,
  selectedId,
  onSelect,
  onClose,
  offset,
  onOffset,
  onRetry,
  preview,
}: {
  datasets: readonly DatasetRecord[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onClose: () => void;
  offset: number;
  onOffset: (offset: number) => void;
  onRetry: () => void;
  preview: DatasetPreviewState;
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
    <>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
        {datasets.map((dataset) => {
          const active = dataset.id === selected?.id;
          return (
            <button
              key={dataset.id}
              type="button"
              id={`dataset-tile-${dataset.id}`}
              aria-haspopup="dialog"
              aria-expanded={active}
              aria-controls={active ? "dataset-dialog" : undefined}
              onClick={() => onSelect(dataset.id)}
              onKeyDown={(event) => openTileFromKey(event, () => onSelect(dataset.id))}
              className="card flex aspect-square min-w-0 items-center justify-center overflow-hidden p-3 text-center hover:bg-row-hover"
            >
              <span className="line-clamp-4 break-words text-sm font-semibold leading-snug">{dataset.name}</span>
            </button>
          );
        })}
      </div>
      {selected ? (
        <DatasetDialog key={selected.id} dataset={selected} onClose={onClose}>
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
        </DatasetDialog>
      ) : null}
    </>
  );
}
