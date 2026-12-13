import { useState } from "react";
import type { DatasetRecord, DatasetVisibility, DatasetVisibilityKind, PublicUser } from "@dash/core";
import { Select, type SelectOption } from "~/components/Select";
import { Button, CheckRow } from "~/components/ui";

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

/** The name of a member. An id with no member gives a fixed label. */
export function personName(members: readonly PublicUser[] | undefined, id: string): string {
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

/** The form that changes who can see one dataset. The details page opens it for a person who can manage the dataset. */
export function AccessForm({
  dataset,
  access,
  id,
}: {
  dataset: DatasetRecord;
  access: DatasetAccessState;
  id: string;
}) {
  const [kind, setKind] = useState<DatasetVisibilityKind>(dataset.visibility.kind);
  const [userIds, setUserIds] = useState<string[]>(dataset.visibility.userIds);
  const people = (access.members ?? []).filter((member) => member.id !== dataset.createdBy);
  const toggle = (person: string, checked: boolean) =>
    setUserIds((current) => (checked ? [...current, person] : current.filter((item) => item !== person)));
  return (
    <section id={id} aria-label="Access" className="card space-y-3 p-4">
      <label className="block max-w-md">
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
    </section>
  );
}
