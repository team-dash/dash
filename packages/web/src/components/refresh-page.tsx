import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AUTO_REFRESH_HELPER, AUTO_REFRESH_LABEL } from "~/components/dataset-access";
import { PageBody, PageHeader } from "~/components/PageHeader";
import { Select } from "~/components/Select";
import { useWorkspace } from "~/components/WorkspaceProvider";
import { Badge, Button, Card, EmptyState, Field, Panel, Switch, TextInput } from "~/components/ui";
import { withOrganizationHeader } from "~/lib/organization";
import { refreshRequest } from "~/lib/refresh-api";

const SCHEDULE_KINDS = [
  { value: "manual", label: "Manual" },
  { value: "every_n_minutes", label: "Every N minutes" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "custom", label: "Custom cron" },
] as const;

type ScheduleKind = (typeof SCHEDULE_KINDS)[number]["value"];

interface NamedId {
  id: string;
  name: string;
}

interface PageFailure {
  code: string;
  createdAt: string;
  jobId: string | null;
}

interface PageJob {
  id: string;
  status: string;
  trigger: string;
  errorCode: string | null;
}

interface PageSchema {
  schemaHash: string | null;
  previousHash: string | null;
  changed: boolean;
}

interface PageDependents {
  datasets: NamedId[];
  charts: NamedId[];
  dashboards: NamedId[];
}

interface PageSchedule {
  kind: string;
  timezone: string;
  cron: string | null;
  enabled: boolean;
  intervalMinutes: number | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
}

interface RefreshPageData {
  executionAllowed: boolean;
  canWrite: boolean;
  workspaceRole: string;
  credentials: Array<{
    id: string;
    name: string;
    kind: string;
    role: "data_analyst" | "data_management";
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    state: "active" | "revoked" | "expired";
  }>;
  sources: Array<{
    id: string;
    name: string;
    kind: string;
    canEdit: boolean;
    schema: PageSchema;
    dependents: PageDependents;
    job: PageJob | null;
    lastRefreshAt: string | null;
    recentFailures: PageFailure[];
  }>;
  datasets: Array<{
    id: string;
    name: string;
    createdBy: string;
    canEdit: boolean;
    autoRefreshOnSourceUpdate: boolean;
    schedule: PageSchedule | null;
    lastRefreshAt: string | null;
    nextRefreshAt: string | null;
    job: PageJob | null;
    schema: PageSchema;
    dependents: PageDependents;
    recentFailures: PageFailure[];
  }>;
  audit: {
    rows: Array<{
      id: string;
      actorUserId: string;
      credentialId: string | null;
      action: string;
      targetKind: string;
      targetId: string;
      result: string;
      code: string | null;
      createdAt: string;
    }>;
    page: number;
    pageSize: number;
    total: number;
  };
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "None";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().replace("T", " ").replace(".000Z", " UTC");
}

function roleLabel(role: "data_analyst" | "data_management"): string {
  return role === "data_management" ? "Data Management" : "Data Analyst";
}

function namesOf(items: NamedId[]): string {
  return items.length === 0 ? "None" : items.map((item) => item.name).join(", ");
}

function scheduleLabel(schedule: PageSchedule | null): string {
  if (!schedule) return "none";
  const frequency =
    schedule.kind === "every_n_minutes"
      ? `every ${schedule.intervalMinutes ?? "?"} minutes`
      : schedule.kind === "custom"
        ? schedule.cron ?? "custom"
        : schedule.kind;
  return `${frequency} · ${schedule.timezone}${schedule.enabled ? "" : " · paused"}`;
}

function scheduleBody(datasetId: string, schedule: PageSchedule, paused: boolean): Record<string, unknown> {
  const parts = cronParts(schedule.cron);
  const body: Record<string, unknown> = {
    datasetId,
    kind: schedule.kind,
    timezone: schedule.timezone,
    enabled: !paused,
    paused,
  };
  if (schedule.kind === "every_n_minutes") body.intervalMinutes = schedule.intervalMinutes;
  if (schedule.kind === "hourly" || schedule.kind === "daily" || schedule.kind === "weekly" || schedule.kind === "monthly") {
    body.minute = Number(parts.minute);
  }
  if (schedule.kind === "daily" || schedule.kind === "weekly" || schedule.kind === "monthly") body.hour = Number(parts.hour);
  if (schedule.kind === "weekly") body.weekday = Number(parts.weekday);
  if (schedule.kind === "monthly") body.monthDay = Number(parts.monthDay);
  if (schedule.kind === "custom") body.cron = schedule.cron;
  return body;
}

function cronParts(cron: string | null): { minute: string; hour: string; weekday: string; monthDay: string } {
  const parts = (cron ?? "").trim().split(/\s+/);
  return {
    minute: parts[0] && parts[0] !== "*" ? parts[0] : "0",
    hour: parts[1] && parts[1] !== "*" ? parts[1] : "0",
    monthDay: parts[2] && parts[2] !== "*" ? parts[2] : "1",
    weekday: parts[4] && parts[4] !== "*" ? parts[4] : "1",
  };
}

function SchemaLine({ schema }: { schema: PageSchema }) {
  return (
    <p className="text-[13px] text-muted-foreground">
      Schema hash {schema.schemaHash ?? "none"}
      {schema.changed ? " · Schema drift" : ""}
    </p>
  );
}

function FailureList({ failures }: { failures: PageFailure[] }) {
  if (failures.length === 0) return <p className="text-[13px] text-muted-foreground">No recent failure.</p>;
  return (
    <ul className="space-y-1 text-[13px]">
      {failures.map((failure) => (
        <li key={`${failure.jobId ?? failure.createdAt}-${failure.code}`}>
          {failure.code} · {formatTime(failure.createdAt)}
        </li>
      ))}
    </ul>
  );
}

function ScheduleEditor({
  datasetId,
  schedule,
  disabled,
  onDone,
}: {
  datasetId: string;
  schedule: PageSchedule | null;
  disabled: boolean;
  onDone: (message: string | null) => void;
}) {
  const { workspace } = useWorkspace();
  const parts = cronParts(schedule?.cron ?? null);
  const [kind, setKind] = useState<ScheduleKind>((schedule?.kind as ScheduleKind) || "manual");
  const [timezone, setTimezone] = useState(schedule?.timezone ?? "UTC");
  const [intervalMinutes, setIntervalMinutes] = useState(String(schedule?.intervalMinutes ?? 15));
  const [hour, setHour] = useState(parts.hour);
  const [minute, setMinute] = useState(parts.minute);
  const [weekday, setWeekday] = useState(parts.weekday);
  const [monthDay, setMonthDay] = useState(parts.monthDay);
  const [cron, setCron] = useState(schedule?.cron ?? "0 0 * * *");
  const save = useMutation({
    mutationFn: async (action: "save" | "pause" | "resume") => {
      if ((action === "pause" || action === "resume") && schedule) {
        return refreshRequest(workspace.id, "/api/refresh/schedule", {
          method: "POST",
          body: JSON.stringify(scheduleBody(datasetId, schedule, action === "pause")),
        });
      }
      const paused = schedule ? !schedule.enabled : false;
      const body: Record<string, unknown> = {
        datasetId,
        kind,
        timezone,
        enabled: !paused,
        paused,
      };
      if (kind === "every_n_minutes") body.intervalMinutes = Number(intervalMinutes);
      if (kind === "hourly" || kind === "daily" || kind === "weekly" || kind === "monthly") {
        body.minute = Number(minute);
      }
      if (kind === "daily" || kind === "weekly" || kind === "monthly") body.hour = Number(hour);
      if (kind === "weekly") body.weekday = Number(weekday);
      if (kind === "monthly") body.monthDay = Number(monthDay);
      if (kind === "custom") body.cron = cron;
      return refreshRequest(workspace.id, "/api/refresh/schedule", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
    onSuccess: (result) => {
      onDone(result.ok ? null : `${result.code}: ${result.message}`);
    },
  });
  if (disabled) return null;
  return (
    <div className="mt-3 space-y-3">
      <Field label="Schedule kind">
        <Select value={kind} options={SCHEDULE_KINDS} onValueChange={setKind} aria-label="Schedule kind" />
      </Field>
      <Field label="Time zone">
        <TextInput value={timezone} onChange={(event) => setTimezone(event.target.value)} />
      </Field>
      {kind === "every_n_minutes" ? (
        <Field label="Interval minutes">
          <TextInput value={intervalMinutes} onChange={(event) => setIntervalMinutes(event.target.value)} />
        </Field>
      ) : null}
      {kind === "hourly" || kind === "daily" || kind === "weekly" || kind === "monthly" ? (
        <Field label="Minute">
          <TextInput value={minute} onChange={(event) => setMinute(event.target.value)} />
        </Field>
      ) : null}
      {kind === "daily" || kind === "weekly" || kind === "monthly" ? (
        <Field label="Hour">
          <TextInput value={hour} onChange={(event) => setHour(event.target.value)} />
        </Field>
      ) : null}
      {kind === "weekly" ? (
        <Field label="Weekday">
          <TextInput value={weekday} onChange={(event) => setWeekday(event.target.value)} />
        </Field>
      ) : null}
      {kind === "monthly" ? (
        <Field label="Month day">
          <TextInput value={monthDay} onChange={(event) => setMonthDay(event.target.value)} />
        </Field>
      ) : null}
      {kind === "custom" ? (
        <Field label="Cron">
          <TextInput value={cron} onChange={(event) => setCron(event.target.value)} />
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="primary" disabled={save.isPending} onClick={() => save.mutate("save")}>
          Save schedule
        </Button>
        {schedule ? (
          <Button
            type="button"
            size="sm"
            disabled={save.isPending}
            onClick={() => save.mutate(schedule.enabled ? "pause" : "resume")}
          >
            {schedule.enabled ? "Pause schedule" : "Resume schedule"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The workspace Refresh page. */
export function RefreshPage() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [auditPage, setAuditPage] = useState(1);
  const [actionError, setActionError] = useState<string | null>(null);
  const page = useQuery({
    queryKey: ["refresh-page", workspace.id, auditPage],
    queryFn: async () => {
      const result = await refreshRequest<RefreshPageData>(
        workspace.id,
        `/api/refresh/page?auditPage=${auditPage}&auditPageSize=20`,
      );
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
      return result;
    },
  });
  const reload = () => queryClient.invalidateQueries({ queryKey: ["refresh-page", workspace.id] });
  const run = async (path: string, body: Record<string, unknown>) => {
    const result = await refreshRequest(workspace.id, path, { method: "POST", body: JSON.stringify(body) });
    if (!result.ok) {
      setActionError(`${result.code}: ${result.message}`);
      return;
    }
    setActionError(null);
    await reload();
  };
  const revoke = async (id: string) => {
    const response = await fetch(`/api/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
      credentials: "include",
      headers: withOrganizationHeader(),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      setActionError(payload?.error?.message ?? "Dash could not revoke the credential.");
      return;
    }
    setActionError(null);
    await reload();
  };
  const data = page.data;
  const readOnly = !data?.canWrite;
  const switchOff = data ? !data.executionAllowed : false;
  const auditPages = useMemo(() => {
    if (!data) return 1;
    return Math.max(1, Math.ceil(data.audit.total / data.audit.pageSize));
  }, [data]);

  return (
    <>
      <PageHeader
        title="Refresh"
        description={`Agent status, schedules, and refresh jobs for the workspace ${workspace.name}.`}
      />
      <PageBody className="space-y-8">
        {page.isError ? (
          <p role="alert" className="text-negative">
            {page.error.message}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className="text-negative">
            {actionError}
          </p>
        ) : null}
        {data ? (
          <>
            <Panel title="Refresh switch" note="An operator sets this switch. This page does not change it.">
              <p>
                Refresh execution is {data.executionAllowed ? "on" : "off"}.
                {switchOff ? " A refresh request returns refresh_disabled while the switch is off." : ""}
              </p>
            </Panel>
            {readOnly ? (
              <p className="text-[13px] text-muted-foreground">This page is read-only for your role.</p>
            ) : null}
            <Panel title="Agent credentials" note="The list shows your credentials in this workspace.">
              {data.credentials.length === 0 ? (
                <EmptyState title="No agent credential.">Connect an agent from the Agents page.</EmptyState>
              ) : (
                <div className="space-y-3">
                  {data.credentials.map((credential) => (
                    <Card key={credential.id} className="space-y-2 p-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-medium">{credential.name}</p>
                        <Badge>{roleLabel(credential.role)}</Badge>
                        <Badge tone={credential.state === "active" ? "positive" : "warning"}>{credential.state}</Badge>
                      </div>
                      <p className="text-[13px] text-muted-foreground">
                        Last activity {formatTime(credential.lastUsedAt)}
                      </p>
                      {credential.state === "active" && workspace.role !== "viewer" ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          aria-label={`Revoke ${credential.name}`}
                          onClick={() => void revoke(credential.id)}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </Card>
                  ))}
                </div>
              )}
            </Panel>
            <Panel title="Data sources">
              {data.sources.length === 0 ? (
                <EmptyState title="No data source." />
              ) : (
                <div className="space-y-3">
                  {data.sources.map((source) => (
                    <Card key={source.id} className="space-y-2 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-medium">
                          {source.name} ({source.kind})
                        </p>
                        {source.canEdit ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={switchOff}
                            aria-label={`Refresh source ${source.name}`}
                            onClick={() => void run("/api/refresh/trigger-source", { dataSourceId: source.id })}
                          >
                            Refresh source
                          </Button>
                        ) : null}
                      </div>
                      <p className="text-[13px] text-muted-foreground">Schedule: none. A source uses the dataset schedules.</p>
                      <p className="text-[13px] text-muted-foreground">
                        Last refresh {formatTime(source.lastRefreshAt)} · Next refresh none
                      </p>
                      <p className="text-[13px] text-muted-foreground">
                        Job {source.job ? `${source.job.status} (${source.job.trigger})` : "none"}
                      </p>
                      <SchemaLine schema={source.schema} />
                      <p className="text-[13px] text-muted-foreground">
                        Datasets {namesOf(source.dependents.datasets)} · Charts {namesOf(source.dependents.charts)} ·
                        Dashboards {namesOf(source.dependents.dashboards)}
                      </p>
                      <FailureList failures={source.recentFailures} />
                    </Card>
                  ))}
                </div>
              )}
            </Panel>
            <Panel title="Datasets">
              {data.datasets.length === 0 ? (
                <EmptyState title="No dataset." />
              ) : (
                <div className="space-y-3">
                  {data.datasets.map((dataset) => (
                    <Card key={dataset.id} className="space-y-2 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-medium">{dataset.name}</p>
                        {dataset.canEdit ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={switchOff}
                            aria-label={`Refresh dataset ${dataset.name}`}
                            onClick={() => void run("/api/refresh/trigger-dataset", { datasetId: dataset.id })}
                          >
                            Refresh dataset
                          </Button>
                        ) : null}
                      </div>
                      <p className="text-[13px] text-muted-foreground">
                        Schedule {scheduleLabel(dataset.schedule)}
                      </p>
                      <p className="text-[13px] text-muted-foreground">
                        Last refresh {formatTime(dataset.lastRefreshAt)} · Next refresh {formatTime(dataset.nextRefreshAt)}
                      </p>
                      <p className="text-[13px] text-muted-foreground">
                        Job {dataset.job ? `${dataset.job.status} (${dataset.job.trigger})` : "none"}
                      </p>
                      <SchemaLine schema={dataset.schema} />
                      <p className="text-[13px] text-muted-foreground">
                        Charts {namesOf(dataset.dependents.charts)} · Dashboards {namesOf(dataset.dependents.dashboards)}
                      </p>
                      <FailureList failures={dataset.recentFailures} />
                      <div className="flex items-start gap-3">
                        <Switch
                          checked={dataset.autoRefreshOnSourceUpdate}
                          disabled={!dataset.canEdit}
                          labelledBy={`auto-refresh-${dataset.id}-label`}
                          describedBy={`auto-refresh-${dataset.id}-helper`}
                          onCheckedChange={(checked) =>
                            void run("/api/refresh/dataset-settings", {
                              datasetId: dataset.id,
                              autoRefreshOnSourceUpdate: checked,
                            })
                          }
                        />
                        <div>
                          <p id={`auto-refresh-${dataset.id}-label`} className="field-label">
                            {AUTO_REFRESH_LABEL}
                          </p>
                          <p id={`auto-refresh-${dataset.id}-helper`} className="mt-1 text-[13px] text-muted-foreground">
                            {AUTO_REFRESH_HELPER}
                          </p>
                        </div>
                      </div>
                      <ScheduleEditor
                        key={`${dataset.id}:${dataset.schedule?.kind ?? "none"}:${dataset.schedule?.enabled ?? ""}:${dataset.schedule?.cron ?? ""}:${dataset.schedule?.timezone ?? ""}`}
                        datasetId={dataset.id}
                        schedule={dataset.schedule}
                        disabled={!dataset.canEdit}
                        onDone={(message) => {
                          setActionError(message);
                          if (!message) void reload();
                        }}
                      />
                    </Card>
                  ))}
                </div>
              )}
            </Panel>
            <Panel title="Agent activity">
              {data.audit.rows.length === 0 ? (
                <EmptyState title="No audit row." />
              ) : (
                <div className="space-y-2">
                  {data.audit.rows.map((row) => (
                    <Card key={row.id} className="p-3 text-[13px]">
                      {row.action} · {row.result}
                      {row.code ? ` · ${row.code}` : ""} · {formatTime(row.createdAt)}
                    </Card>
                  ))}
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" disabled={auditPage <= 1} onClick={() => setAuditPage((page) => page - 1)}>
                      Previous
                    </Button>
                    <p className="text-[13px] text-muted-foreground">
                      Page {data.audit.page} of {auditPages}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      disabled={auditPage >= auditPages}
                      onClick={() => setAuditPage((page) => page + 1)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </Panel>
          </>
        ) : page.isPending ? (
          <p className="text-[13px] text-muted-foreground">Dash reads the refresh state.</p>
        ) : null}
      </PageBody>
    </>
  );
}
