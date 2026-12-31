import type { SystemOrganization, OrganizationLimits } from "@dash/core";
import type { SystemChange } from "~/components/system-confirm";
import { Field, TextArea, TextInput } from "~/components/ui";

const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

const LIMIT_LABELS: Record<keyof OrganizationLimits, string> = {
  queries: "Queries at the same time",
  jobs: "Refresh jobs that wait or run",
  sources: "Data sources",
  rows: "Stored dataset rows",
};
const LIMITS = Object.keys(LIMIT_LABELS) as (keyof OrganizationLimits)[];

export const createOrganizationChange: SystemChange = {
  title: "Create an organization",
  note: "Dash sends an invitation to the first admin by email.",
  confirm: "Create",
  method: "POST",
  path: "/system/api/organizations",
  fields: (
    <>
      <Field label="Name">
        <TextInput name="name" maxLength={80} autoComplete="off" required />
      </Field>
      <Field label="Email of the first admin">
        <TextInput name="adminEmail" type="email" autoComplete="off" required />
      </Field>
    </>
  ),
  body: (form) => ({ name: text(form, "name"), adminEmail: text(form, "adminEmail") }),
  done: (response) =>
    response.invited
      ? "Dash created the organization and sent the invitation."
      : "Dash created the organization, but could not send the email. Use Invite an admin to try again.",
};

export const accountChange: SystemChange = {
  title: "Disable or enable an account",
  note: "A disabled person cannot sign in to any organization. Their tokens and agents do not work.",
  confirm: "Save",
  method: "PATCH",
  path: "/system/api/accounts",
  fields: (
    <>
      <Field label="Email of the person">
        <TextInput name="email" type="email" autoComplete="off" required />
      </Field>
      <fieldset className="flex gap-4">
        <legend className="field-label">Account</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="state" value="disabled" defaultChecked /> Disabled
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="state" value="enabled" /> Enabled
        </label>
      </fieldset>
    </>
  ),
  body: (form) => ({ email: text(form, "email"), disabled: form.get("state") === "disabled" }),
  done: () => "Dash changed the account.",
};

/** Give the role to a person, or take it away. */
export function systemAdminChange(remove?: { email: string }): SystemChange {
  const email = remove?.email;
  return {
    title: email ? `Remove ${email}` : "Add a System Admin",
    note: email
      ? "The person cannot manage this server after this change. Their account and organizations do not change."
      : "The person can manage all organizations and accounts of this server. They must have an account.",
    confirm: email ? "Remove" : "Add",
    destructive: email !== undefined,
    method: "PATCH",
    path: "/system/api/admins",
    fields: email ? undefined : (
      <Field label="Email of the person">
        <TextInput name="email" type="email" autoComplete="off" required />
      </Field>
    ),
    body: (form) => ({ email: email ?? text(form, "email"), systemAdmin: email === undefined }),
    done: () => "Dash changed the System Admins.",
  };
}

/** The changes that are possible for the status of one organization. */
export function changesFor(organization: SystemOrganization): SystemChange[] {
  const { name, status, limits } = organization;
  const patch = (
    change: Omit<SystemChange, "method" | "path" | "body"> & { action: string; body?: SystemChange["body"] },
  ): SystemChange => ({
    ...change,
    method: "PATCH",
    path: `/system/api/organizations/${organization.id}`,
    body: (form) => ({ action: change.action, ...change.body?.(form) }),
  });

  if (status === "deleting") {
    return [
      patch({
        action: "keep",
        title: `Keep ${name}`,
        note: "The deletion stops. The organization stays suspended until you resume it.",
        confirm: "Keep",
        done: () => `Dash does not delete ${name}.`,
      }),
    ];
  }

  const list: SystemChange[] = [];
  if (status === "provisioning") {
    list.push(
      patch({
        action: "complete",
        title: `Complete ${name}`,
        note: "The creation of this organization stopped. Dash does the missing steps.",
        confirm: "Complete",
        done: () => `${name} is active.`,
      }),
    );
  }
  if (organization.needsAdmin) {
    list.push(
      patch({
        action: "invite_admin",
        title: `Invite an admin to ${name}`,
        note: "This organization has no admin. Dash sends an invitation by email.",
        confirm: "Send invitation",
        fields: (
          <Field label="Email of the admin">
            <TextInput name="email" type="email" autoComplete="off" required />
          </Field>
        ),
        body: (form) => ({ email: text(form, "email") }),
        done: () => "Dash sent the invitation.",
      }),
    );
  }
  if (organization.member && status === "active") {
    list.push(
      patch({
        action: "leave",
        title: `Leave ${name}`,
        note: "You lose the access to its data. A different admin gets your datasets.",
        confirm: "Leave",
        done: () => `You are not a member of ${name} now.`,
      }),
    );
  } else if (status === "active") {
    list.push(
      patch({
        action: "join",
        title: `Join ${name}`,
        note: "You become an admin and can see its data. Its admins see that you joined.",
        confirm: "Join",
        done: () => `You are an admin of ${name} now.`,
      }),
    );
  }
  list.push(
    patch({
      action: "rename",
      title: `Rename ${name}`,
      confirm: "Rename",
      fields: (
        <Field label="New name">
          <TextInput name="name" defaultValue={name} maxLength={80} autoComplete="off" required />
        </Field>
      ),
      body: (form) => ({ name: text(form, "name") }),
      done: () => "Dash changed the name.",
    }),
    patch({
      action: "limits",
      title: `Limits of ${name}`,
      confirm: "Save",
      fields: LIMITS.map((key) => (
        <Field key={key} label={LIMIT_LABELS[key]}>
          <TextInput name={key} type="number" min={1} defaultValue={limits[key]} required />
        </Field>
      )),
      body: (form) => ({ limits: Object.fromEntries(LIMITS.map((key) => [key, Number(form.get(key))])) }),
      done: () => "Dash changed the limits.",
    }),
    patch({
      action: "private_ranges",
      title: `Private networks of ${name}`,
      note: "The data sources of this organization can connect to these private addresses. Add only networks that belong to this organization.",
      confirm: "Save",
      fields: (
        <Field label="Address ranges" hint="Use one range on each line, such as 10.20.0.0/16.">
          <TextArea
            name="ranges"
            rows={4}
            spellCheck={false}
            defaultValue={organization.privateRanges.join("\n")}
            placeholder="10.20.0.0/16"
          />
        </Field>
      ),
      body: (form) => ({ ranges: text(form, "ranges").split(/[\s,]+/).filter(Boolean) }),
      done: () => "Dash changed the private networks.",
    }),
  );
  if (status === "active") {
    list.push(
      patch({
        action: "suspend",
        title: `Suspend ${name}`,
        note: "Nobody can open the organization, and its jobs stop. Its data stays.",
        confirm: "Suspend",
        destructive: true,
        done: () => `${name} is suspended.`,
      }),
    );
  }
  if (status === "suspended") {
    list.push(
      patch({ action: "resume", title: `Resume ${name}`, confirm: "Resume", done: () => `${name} is active.` }),
    );
  }
  list.push(
    patch({
      action: "delete",
      title: `Delete ${name}`,
      note: "The organization stops now. After 30 days, Dash removes its data. You can stop the deletion before that time.",
      confirm: "Delete",
      destructive: true,
      fields: (
        <Field label={`Type ${name} to continue`}>
          <TextInput name="name" autoComplete="off" required />
        </Field>
      ),
      body: (form) => ({ name: text(form, "name") }),
      done: () => `Dash deletes ${name} after 30 days.`,
    }),
  );
  return list;
}
