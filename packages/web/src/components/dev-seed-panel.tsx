import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Circle, Loader2, MinusCircle, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "~/lib/api";
import { Select, type SelectOption } from "~/components/Select";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Badge, Button, Card, Field, Panel } from "~/components/ui";

type Size = "small" | "standard";
type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";
type ConfirmAction = "seed" | "remove" | "fresh";

interface SeedStep {
  domain: string;
  label: string;
  sourceId: string;
  sourceName: string;
  namespace: string;
  status: StepStatus;
  rows: number;
  error: string | null;
  phase?: "erase" | "seed";
}

interface EraseTarget {
  sourceId: string;
  sourceName: string;
  domain: string;
  label: string;
  namespace: string;
}

interface PlanResponse {
  plan: {
    planId: string;
    size: Size;
    assignments: { domain: string; label: string; sourceId: string; sourceName: string; kind: string; namespace: string }[];
    sources: { id: string; name: string; kind: string; status: "target" | "unused" | "unsupported" | "refused"; reason: string | null; domains: string[] }[];
  };
  state: {
    status: "idle" | "running" | "succeeded" | "failed";
    action: "seed" | "remove" | "fresh" | null;
    phase: "erasing" | "seeding" | null;
    size: Size | null;
    asOf: string | null;
    finishedAt: string | null;
    error: string | null;
    steps: SeedStep[];
    workspaceId: string | null;
    dashboards: { id: string; name: string }[];
    hasSeedData: boolean;
  };
  erase: {
    targets: EraseTarget[];
    kept: { label: string; ownerName: string }[];
  };
}

/** One line per source, with the domains that Start fresh erases. */
function eraseGroups(targets: readonly EraseTarget[]): { sourceId: string; sourceName: string; labels: string[] }[] {
  const groups = new Map<string, { sourceId: string; sourceName: string; labels: string[] }>();
  for (const item of targets) {
    const group = groups.get(item.sourceId) ?? { sourceId: item.sourceId, sourceName: item.sourceName, labels: [] };
    group.labels.push(item.label);
    groups.set(item.sourceId, group);
  }
  return [...groups.values()];
}

function freshTitle(phase: "erasing" | "seeding" | null, running: boolean, status: string): string {
  if (running && phase === "erasing") return "Erase phase in progress";
  if (running && phase === "seeding") return "Seed phase in progress";
  if (running) return "Start fresh in progress";
  if (status === "succeeded") return "Start fresh finished";
  if (status === "failed") return "Start fresh failed";
  return "Start fresh";
}

const SIZE_OPTIONS: SelectOption<Size>[] = [
  { value: "small", label: "Small", description: "About 23,000 rows, fast" },
  { value: "standard", label: "Standard", description: "About 190,000 rows" },
];

const ALL_SOURCES = "";

interface SeedSourceOption {
  id: string;
  name: string;
  kind: string;
  status: "target" | "unused" | "unsupported" | "refused";
}

/** All sources, then one entry for each source that has a seed writer. */
export function seedTargetOptions(sources: readonly SeedSourceOption[]): SelectOption<string>[] {
  return [
    { value: ALL_SOURCES, label: "All sources", description: "Dash picks a source for each domain." },
    ...sources
      .filter((source) => source.status === "target" || source.status === "unused")
      .map((source) => ({ value: source.id, label: source.name, description: source.kind })),
  ];
}

const DOMAIN_LABELS: Record<string, string> = {
  app: "Product database",
  billing: "Billing",
  crm: "Sales CRM",
  finance: "Finance warehouse",
  product: "Product analytics",
  marketing: "Marketing analytics",
  support: "Customer support",
};

function StepList({ steps }: { steps: readonly SeedStep[] }) {
  return (
    <ul className="space-y-1.5">
      {steps.map((step) => (
        <li key={`${step.phase ?? "run"}-${step.sourceId}-${step.domain}-${step.namespace}`} className="flex items-start gap-2">
          <span className="mt-0.5"><StepIcon status={step.status} /></span>
          <span>
            <span className="text-foreground">{step.label}</span>
            <span className="text-muted-foreground"> → {step.namespace} in {step.sourceName}</span>
            {step.rows > 0 ? <span className="tabular text-muted-foreground"> · {step.rows.toLocaleString()} rows</span> : null}
            {step.error ? (
              <span className={step.status === "skipped" ? "block text-muted-foreground" : "block text-negative"}>{step.error}</span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

function StepIcon({ status }: { status: StepStatus }) {
  if (status === "running") return <Loader2 aria-hidden className="size-4 animate-spin text-muted-foreground" />;
  if (status === "done") return <CheckCircle2 aria-hidden className="size-4 text-positive" />;
  if (status === "failed") return <XCircle aria-hidden className="size-4 text-negative" />;
  if (status === "skipped") return <MinusCircle aria-hidden className="size-4 text-muted-foreground" />;
  return <Circle aria-hidden className="size-4 text-muted-foreground" />;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

/**
 * Seeds the configured data sources with the Fernway sample company. The
 * server answers 404 unless DEMO_ENVIRONMENT is true, so the panel stays hidden.
 */
export function DevSeedPanel() {
  const { workspace, workspaceApi } = useWorkspace();
  const queryClient = useQueryClient();
  const [size, setSize] = useState<Size>("standard");
  const [sourceId, setSourceId] = useState(ALL_SOURCES);
  const [confirming, setConfirming] = useState<ConfirmAction | null>(null);
  const query = useQuery({
    queryKey: ["dev-seed", workspace.id, size, sourceId],
    queryFn: async () => {
      try {
        const selected = sourceId ? `&sourceId=${encodeURIComponent(sourceId)}` : "";
        return await workspaceApi<PlanResponse>(`/api/dev-seed?size=${size}${selected}`);
      } catch (error) {
        // A 404 with no source id means the demo flag is off. The panel stays hidden.
        if (error instanceof ApiError && error.status === 404 && !sourceId) return null;
        throw error;
      }
    },
    refetchInterval: (current) => (current.state.data?.state.status === "running" ? 1500 : false),
  });
  const status = query.data?.state.status;
  const previous = useRef(status);
  useEffect(() => {
    // A finished run can add a workspace and dashboards.
    if (previous.current === "running" && status !== "running") {
      void queryClient.invalidateQueries({ queryKey: ["workspaces"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboards"] });
    }
    previous.current = status;
  }, [status, queryClient]);

  const start = useMutation({
    mutationFn: async () =>
      workspaceApi("/api/dev-seed", {
        method: "POST",
        body: JSON.stringify({
          planId: query.data?.plan.planId,
          size,
          ...(sourceId ? { sourceId } : {}),
        }),
      }),
    onSettled: async () => {
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["dev-seed"] });
    },
  });
  const remove = useMutation({
    mutationFn: async () => {
      const selected = sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : "";
      return workspaceApi(`/api/dev-seed${selected}`, { method: "DELETE" });
    },
    onSettled: async () => {
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["dev-seed"] });
    },
  });
  const fresh = useMutation({
    mutationFn: async () =>
      workspaceApi("/api/dev-seed", {
        method: "POST",
        body: JSON.stringify({
          planId: query.data?.plan.planId,
          size,
          fresh: true,
          ...(sourceId ? { sourceId } : {}),
        }),
      }),
    onSettled: async () => {
      setConfirming(null);
      await queryClient.invalidateQueries({ queryKey: ["dev-seed"] });
    },
  });

  if (query.data === null) return null;
  if (query.isError) {
    return (
      <Panel title="Sample company data">
        <p role="alert" className="text-negative">{errorText(query.error, "Could not load the seed plan.")}</p>
      </Panel>
    );
  }
  if (!query.data) return null;

  const { plan, state } = query.data;
  const erase = query.data.erase ?? { targets: [], kept: [] };
  const running = state.status === "running";
  const hasTargets = plan.assignments.length > 0;
  const targetOptions = seedTargetOptions(plan.sources);
  const selectedSource = plan.sources.find((source) => source.id === sourceId);

  return (
    <Panel
      aria-labelledby="dev-seed-title"
      title={
        <span className="flex items-center gap-2">
          <span id="dev-seed-title">Sample company data</span>
          <Badge tone="warning">Demo</Badge>
        </span>
      }
      note={
        <>
          Fernway, Inc. is a fictional B2B SaaS company. Seeding writes 36 months of its data into your data sources
          and adds six dashboards in the shared <strong className="font-medium text-foreground">Fernway</strong> workspace. The numbers
          agree across sources. For example, finance MRR equals the subscriptions in the product database.
        </>
      }
    >
      <Card className="overflow-hidden">
      <div className="table-scroll">
        <table className="table">
          <caption className="sr-only">Where each part of the dataset goes</caption>
          <thead>
            <tr>
              <th scope="col">Data source</th>
              <th scope="col">Kind</th>
              <th scope="col">Receives</th>
            </tr>
          </thead>
          <tbody>
            {plan.sources.map((source) => (
              <tr key={source.id} className="align-top">
                <td>{source.name}</td>
                <td className="text-muted-foreground">{source.kind}</td>
                <td>
                  {source.status === "target" ? (
                    <>
                      {source.domains.map((domain) => DOMAIN_LABELS[domain] ?? domain).join(", ")}
                      {source.reason ? <span className="block text-muted-foreground">{source.reason}</span> : null}
                    </>
                  ) : (
                    <span className={source.status === "refused" ? "text-negative" : "text-muted-foreground"}>{source.reason}</span>
                  )}
                </td>
              </tr>
            ))}
            {plan.sources.length === 0 ? (
              <tr>
                <td colSpan={3} className="text-muted-foreground">No data sources yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="space-y-5 border-t border-border p-5">

      {!hasTargets ? (
        <p className="text-muted-foreground">
          Add a Postgres, MongoDB, BigQuery, Neo4j, Oracle, or MySQL data source on the{" "}
          <Link to="/data-sources" className="link">Data sources</Link> page first.
        </p>
      ) : null}

      <Field label="Target data source">
        <Select
          value={targetOptions.some((option) => option.value === sourceId) ? sourceId : ALL_SOURCES}
          options={targetOptions}
          onValueChange={(value) => {
            setConfirming(null);
            setSourceId(value);
          }}
          disabled={running}
          aria-label="Target data source"
        />
      </Field>

      <Field label="Dataset size">
        <Select value={size} options={SIZE_OPTIONS} onValueChange={setSize} disabled={running} />
      </Field>

      {confirming === "seed" ? (
        <div className="space-y-3 rounded-md border border-border bg-surface p-4" role="group" aria-label="Confirm seed">
          <p>Dash will create or replace these targets. It refuses any target that holds data it did not create.</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            {plan.assignments.map((item) => (
              <li key={`${item.domain}-${item.sourceId}`}>
                <span className="text-foreground">{item.label}</span>: <code>{item.namespace}</code> in {item.sourceName}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button variant="primary" type="button" onClick={() => start.mutate()} disabled={start.isPending}>
              {start.isPending ? "Starting…" : "Seed data sources"}
            </Button>
            <Button type="button" onClick={() => setConfirming(null)}>Cancel</Button>
          </div>
        </div>
      ) : confirming === "remove" ? (
        <div className="space-y-3 rounded-md border border-negative-border bg-negative-soft p-4" role="group" aria-label="Confirm removal">
          <p>
            {selectedSource
              ? `Dash will drop the seeded data on ${selectedSource.name}. Other sources stay as they are.`
              : "Dash will drop the seeded data on every source, and delete the seeded dashboards."}
          </p>
          <div className="flex gap-2">
            <Button variant="destructive" type="button" onClick={() => remove.mutate()} disabled={remove.isPending}>
              {remove.isPending ? "Starting…" : "Remove sample data"}
            </Button>
            <Button type="button" onClick={() => setConfirming(null)}>Cancel</Button>
          </div>
        </div>
      ) : confirming === "fresh" ? (
        <div className="space-y-3 rounded-md border border-negative-border bg-negative-soft p-4" role="dialog" aria-labelledby="start-fresh-title">
          <h3 id="start-fresh-title" className="font-medium">Start fresh</h3>
          {erase.targets.length > 0 ? (
            <>
              <p>Dash will erase the sample data below. Then Dash will seed it again. You cannot undo this.</p>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {eraseGroups(erase.targets).map((group) => (
                  <li key={group.sourceId}>
                    <span className="text-foreground">{group.sourceName}</span>: {group.labels.join(", ")}
                  </li>
                ))}
              </ul>
              <p>Dash erases only data that a seed run recorded. Other tables stay.</p>
            </>
          ) : (
            <p>This target has no recorded sample data. Dash will seed it.</p>
          )}
          {erase.kept.length > 0 ? (
            <>
              <p>Dash will not erase these domains. Another source owns the same database.</p>
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {erase.kept.map((item) => (
                  <li key={`${item.ownerName}-${item.label}`}>
                    <span className="text-foreground">{item.label}</span> in {item.ownerName}
                  </li>
                ))}
              </ul>
              <p>Dash will not write those domains again.</p>
            </>
          ) : null}
          <div className="flex gap-2">
            <Button variant="destructive" type="button" onClick={() => fresh.mutate()} disabled={fresh.isPending}>
              {fresh.isPending ? "Starting…" : "Start fresh"}
            </Button>
            <Button type="button" onClick={() => setConfirming(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" type="button" onClick={() => setConfirming("seed")} disabled={!hasTargets || running}>
            Seed data sources
          </Button>
          <Button type="button" onClick={() => setConfirming("fresh")} disabled={!hasTargets || running}>
            Start fresh
          </Button>
          {state.hasSeedData ? (
            <Button type="button" onClick={() => setConfirming("remove")} disabled={running}>
              Remove sample data
            </Button>
          ) : null}
        </div>
      )}

      {start.isError || remove.isError || fresh.isError ? (
        <p role="alert" className="text-negative">
          {errorText(start.error ?? remove.error ?? fresh.error, "Could not start the run.")}
        </p>
      ) : null}

      {state.steps.length > 0 || (state.action === "fresh" && running) ? (
        <div role="status" aria-live="polite" className="space-y-2">
          <h3 className="font-medium">
            {state.action === "fresh"
              ? freshTitle(state.phase, running, state.status)
              : `${state.action === "remove" ? "Removal" : "Seed run"}${running ? " in progress" : state.status === "succeeded" ? " finished" : state.status === "failed" ? " failed" : ""}`}
          </h3>
          {state.action === "fresh" ? (
            <>
              <h4 className="font-medium">Erase</h4>
              <StepList steps={state.steps.filter((step) => step.phase === "erase")} />
              {state.steps.some((step) => step.phase === "seed") ? (
                <>
                  <h4 className="font-medium">Seed</h4>
                  <StepList steps={state.steps.filter((step) => step.phase === "seed")} />
                </>
              ) : running ? (
                <p className="text-muted-foreground">The seed starts after the erase.</p>
              ) : null}
            </>
          ) : (
            <StepList steps={state.steps} />
          )}
          {state.error ? <p className="text-negative">{state.error}</p> : null}
        </div>
      ) : null}

      {!running && state.dashboards.length > 0 && state.workspaceId ? (
        <div className="space-y-2">
          <h3 className="font-medium">Dashboards</h3>
          <ul className="flex flex-wrap gap-2">
            {state.dashboards.map((dashboard) => (
              <li key={dashboard.id}>
                <Link
                  to="/dashboards/$dashboardId"
                  params={{ dashboardId: dashboard.id }}
                  search={{ workspace: state.workspaceId ?? undefined }}
                  className="btn btn-sm"
                >
                  {dashboard.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      </div>
      </Card>
    </Panel>
  );
}
