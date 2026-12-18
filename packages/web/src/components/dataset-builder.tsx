import type { MergeOutputColumn, MergeQuality } from "@dash/core";
import type { ReactNode } from "react";
import { MergeQualityPanel } from "~/components/merge-quality-panel";
import { Select, type SelectOption } from "~/components/Select";
import { Button, CheckRow, Field, TextInput } from "~/components/ui";
import {
  addSource,
  availableInputs,
  blankJoin,
  buildMergeDraft,
  columnsFor,
  removeSource,
  stepName,
  type BuilderState,
  type DraftJoin,
  type DraftKey,
  type DraftStep,
  type DraftUnion,
} from "~/lib/dataset-build";

export interface BuilderDataSource {
  id: string;
  name: string;
  kind: string;
}

export interface BuilderResource {
  id: string;
  label: string;
}

export interface BuilderSuggestion {
  left: string;
  right: string;
  score: number;
  keyCoercion: DraftJoin["keyCoercion"];
  reasons: string[];
}

export interface BuilderPreview {
  columns: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  quality: MergeQuality;
}

const JOIN_OPTIONS: SelectOption<DraftJoin["joinType"]>[] = [
  { value: "inner", label: "Inner" },
  { value: "left", label: "Left" },
  { value: "full", label: "Full" },
];

const COERCION_OPTIONS: SelectOption<DraftJoin["keyCoercion"]>[] = [
  { value: "strict", label: "Strict" },
  { value: "string", label: "String" },
  { value: "number", label: "Number" },
];

function Labeled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="block">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="mt-1.5 block text-[13px] text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

function options(items: readonly string[], placeholder: string): SelectOption[] {
  return [{ value: "", label: placeholder }, ...items.map((item) => ({ value: item, label: item }))];
}

function cellText(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/**
 * The dataset builder.
 * Pick sources, then join or union. Preview shows rows and the quality panel.
 */
export function DatasetBuilder({
  state,
  dataSources,
  resourcesBySource,
  pendingAliases,
  suggestions,
  preview,
  previewError,
  saveError,
  busy,
  canSave,
  onChange,
  onName,
  onAcknowledge,
  onOverwrite,
  onPreview,
  onSave,
}: {
  state: BuilderState;
  dataSources: readonly BuilderDataSource[];
  resourcesBySource: Readonly<Record<string, readonly BuilderResource[]>>;
  pendingAliases: readonly string[];
  suggestions: readonly (readonly BuilderSuggestion[])[];
  preview: BuilderPreview | null;
  previewError?: string;
  saveError?: string;
  busy: "preview" | "save" | null;
  canSave: boolean;
  onChange: (state: BuilderState) => void;
  onName: (name: string) => void;
  onAcknowledge: (value: boolean) => void;
  onOverwrite: (value: boolean) => void;
  onPreview: () => void;
  onSave: () => void;
}) {
  const draft = buildMergeDraft(state.sources, state.steps);
  const blocked = preview?.quality.guard.blocked === true;
  const saveDisabled =
    !canSave || !draft.ok || preview === null || state.name.trim().length === 0 || (blocked && !state.acknowledge) || busy !== null;
  const sourceOptions: SelectOption[] = [
    { value: "", label: "Select a source" },
    ...dataSources.map((source) => ({ value: source.id, label: source.name, description: source.kind })),
  ];

  function patchStep(index: number, step: DraftStep) {
    const steps = state.steps.map((item, itemIndex) => (itemIndex === index ? step : item));
    onChange({ ...state, steps, acknowledge: false });
  }

  return (
    <div className="card space-y-6 p-4">
      <div className="space-y-4">
        <h3 className="text-[13px] font-medium">Sources</h3>
        {state.sources.map((source, index) => {
          const resources = resourcesBySource[source.dataSourceId] ?? [];
          const resourceOptions: SelectOption[] = [
            { value: "", label: source.dataSourceId ? "Select a resource" : "Select a source first" },
            ...resources.map((resource) => ({ value: resource.id, label: resource.label })),
          ];
          return (
            <div key={source.alias} className="grid gap-3 sm:grid-cols-2">
              <Labeled label={`Source ${source.alias.toUpperCase()}`}>
                <Select
                  aria-label={`Source ${source.alias.toUpperCase()}`}
                  value={source.dataSourceId}
                  options={sourceOptions}
                  placeholder="Select a source"
                  onValueChange={(dataSourceId) => {
                    const sources = state.sources.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, dataSourceId, resource: "", columns: [] } : item,
                    );
                    onChange({ ...state, sources, acknowledge: false });
                  }}
                />
              </Labeled>
              <Labeled label="Resource">
                <Select
                  aria-label={`Resource for source ${source.alias.toUpperCase()}`}
                  value={source.resource}
                  options={resourceOptions}
                  placeholder="Select a resource"
                  disabled={!source.dataSourceId}
                  onValueChange={(resource) => {
                    const match = resources.find((item) => item.id === resource);
                    const sources = state.sources.map((item, itemIndex) =>
                      itemIndex === index ? { ...item, resource, columns: match ? item.columns : [] } : item,
                    );
                    onChange({ ...state, sources, acknowledge: false });
                  }}
                />
                {pendingAliases.includes(source.alias) ? (
                  <span className="mt-1.5 block text-[13px] text-muted-foreground">Dash reads the columns.</span>
                ) : null}
              </Labeled>
            </div>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => onChange(addSource({ ...state, acknowledge: false }))} disabled={state.sources.length >= 8}>
            Add source
          </Button>
          {state.sources.length > 2 ? (
            <Button type="button" size="sm" onClick={() => onChange(removeSource(state, state.sources.length - 1))}>
              Remove last source
            </Button>
          ) : null}
        </div>
      </div>

      <div className="space-y-4">
        <h3 className="text-[13px] font-medium">Steps</h3>
        {state.steps.map((step, index) => (
          <StepEditor
            key={stepName(index)}
            index={index}
            step={step}
            state={state}
            suggestions={suggestions[index] ?? []}
            onStep={(next) => patchStep(index, next)}
            onRemove={
              state.steps.length > 1
                ? () => onChange({ ...state, steps: state.steps.filter((_, item) => item !== index), acknowledge: false })
                : undefined
            }
          />
        ))}
        <Button
          type="button"
          size="sm"
          disabled={state.steps.length >= 8}
          onClick={() =>
            onChange({
              ...state,
              acknowledge: false,
              steps: [...state.steps, blankJoin(state.sources[0]?.alias ?? "a", state.sources[1]?.alias ?? "b")],
            })
          }
        >
          Add step
        </Button>
      </div>

      <Field label="Dataset name">
        <TextInput value={state.name} maxLength={80} onChange={(event) => onName(event.target.value)} />
      </Field>

      {!draft.ok ? <p className="text-[13px] text-muted-foreground">{draft.message}</p> : null}
      {previewError ? (
        <p role="alert" className="text-[13px] text-negative">
          {previewError}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onPreview} disabled={!draft.ok || busy !== null}>
          {busy === "preview" ? "Dash builds the preview" : "Preview"}
        </Button>
        {canSave ? (
          <Button type="button" variant="primary" onClick={onSave} disabled={saveDisabled}>
            {busy === "save" ? "Dash saves the dataset" : "Save dataset"}
          </Button>
        ) : (
          <p className="text-[13px] text-muted-foreground">You cannot save a dataset.</p>
        )}
      </div>

      {preview ? (
        <div className="space-y-4">
          <PreviewTable preview={preview} />
          <MergeQualityPanel quality={preview.quality} />
          {blocked ? (
            <CheckRow checked={state.acknowledge} onChange={(event) => onAcknowledge(event.target.checked)}>
              I agree to save this merge.
            </CheckRow>
          ) : null}
          {saveError ? (
            <p role="alert" className="text-[13px] text-negative">
              {saveError}
            </p>
          ) : null}
          {saveError?.includes("already exists") ? (
            <CheckRow checked={state.overwrite} onChange={(event) => onOverwrite(event.target.checked)}>
              Replace the dataset with this name.
            </CheckRow>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function StepEditor({
  index,
  step,
  state,
  suggestions,
  onStep,
  onRemove,
}: {
  index: number;
  step: DraftStep;
  state: BuilderState;
  suggestions: readonly BuilderSuggestion[];
  onStep: (step: DraftStep) => void;
  onRemove?: () => void;
}) {
  const inputs = availableInputs(state.sources, index);
  const inputOptions: SelectOption[] = inputs.map((input) => ({ value: input.value, label: input.label }));
  return (
    <section aria-label={`Step ${index + 1}`} className="space-y-3 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[13px] font-medium">Step {index + 1}</h4>
        {onRemove ? (
          <Button type="button" size="sm" variant="ghost" onClick={onRemove}>
            Remove step
          </Button>
        ) : null}
      </div>
      <Labeled label="Operation">
        <Select
          aria-label={`Operation for step ${index + 1}`}
          value={step.op}
          options={[
            { value: "join", label: "Join" },
            { value: "union", label: "Union" },
          ]}
          onValueChange={(op) => {
            if (op === "union") {
              const next: DraftUnion = { op: "union", inputs: inputs.slice(0, 2).map((input) => input.value) };
              onStep(next);
              return;
            }
            onStep(blankJoin(inputs[0]?.value ?? "a", inputs[1]?.value ?? "b"));
          }}
        />
      </Labeled>
      {step.op === "union" ? (
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-medium">Inputs</legend>
          {inputs.map((input) => (
            <CheckRow
              key={input.value}
              checked={step.inputs.includes(input.value)}
              onChange={(event) => {
                const inputsNext = event.target.checked
                  ? [...step.inputs, input.value]
                  : step.inputs.filter((item) => item !== input.value);
                onStep({ ...step, inputs: inputsNext });
              }}
            >
              {input.label}
            </CheckRow>
          ))}
        </fieldset>
      ) : (
        <JoinFields index={index} step={step} state={state} inputOptions={inputOptions} suggestions={suggestions} onStep={onStep} />
      )}
    </section>
  );
}

function JoinFields({
  index,
  step,
  state,
  inputOptions,
  suggestions,
  onStep,
}: {
  index: number;
  step: DraftJoin;
  state: BuilderState;
  inputOptions: readonly SelectOption[];
  suggestions: readonly BuilderSuggestion[];
  onStep: (step: DraftStep) => void;
}) {
  const leftColumns = columnsFor(state.sources, state.steps, index, step.left);
  const rightColumns = columnsFor(state.sources, state.steps, index, step.right);
  function setKeys(keys: DraftKey[]) {
    onStep({ ...step, keys });
  }
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Labeled label="Left">
          <Select aria-label={`Left input for step ${index + 1}`} value={step.left} options={inputOptions} onValueChange={(left) => onStep({ ...step, left })} />
        </Labeled>
        <Labeled label="Right">
          <Select aria-label={`Right input for step ${index + 1}`} value={step.right} options={inputOptions} onValueChange={(right) => onStep({ ...step, right })} />
        </Labeled>
        <Labeled label="Join">
          <Select aria-label={`Join type for step ${index + 1}`} value={step.joinType} options={JOIN_OPTIONS} onValueChange={(joinType) => onStep({ ...step, joinType })}           />
        </Labeled>
      </div>
      <Labeled label="Key type" hint="Strict compares one type. String compares text. Number compares the numeric value.">
        <Select
          aria-label={`Key type for step ${index + 1}`}
          value={step.keyCoercion}
          options={COERCION_OPTIONS}
          onValueChange={(keyCoercion) => onStep({ ...step, keyCoercion })}
        />
      </Labeled>
      <div className="flex flex-wrap gap-4">
        <CheckRow checked={step.trim} onChange={(event) => onStep({ ...step, trim: event.target.checked })}>
          Trim keys
        </CheckRow>
        <CheckRow checked={step.lower} onChange={(event) => onStep({ ...step, lower: event.target.checked })}>
          Lower case
        </CheckRow>
      </div>
      <div className="space-y-2">
        <p className="text-[13px] font-medium">Keys</p>
        {step.keys.map((key, keyIndex) => (
          <div key={`${step.left}-${step.right}-${keyIndex}`} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Select
              aria-label={`Left key ${keyIndex + 1} for step ${index + 1}`}
              value={key.left}
              options={options(leftColumns, "Left column")}
              placeholder="Left column"
              onValueChange={(left) => setKeys(step.keys.map((item, itemIndex) => (itemIndex === keyIndex ? { ...item, left } : item)))}
            />
            <Select
              aria-label={`Right key ${keyIndex + 1} for step ${index + 1}`}
              value={key.right}
              options={options(rightColumns, "Right column")}
              placeholder="Right column"
              onValueChange={(right) => setKeys(step.keys.map((item, itemIndex) => (itemIndex === keyIndex ? { ...item, right } : item)))}
            />
            {step.keys.length > 1 ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setKeys(step.keys.filter((_, itemIndex) => itemIndex !== keyIndex))}
              >
                Remove key
              </Button>
            ) : null}
          </div>
        ))}
        <Button type="button" size="sm" disabled={step.keys.length >= 8} onClick={() => setKeys([...step.keys, { left: "", right: "" }])}>
          Add key
        </Button>
      </div>
      {suggestions.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[13px] font-medium">Suggested keys</p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <Button
                key={`${suggestion.left}=${suggestion.right}`}
                type="button"
                size="sm"
                title={suggestion.reasons.join(", ")}
                onClick={() => onStep(applySuggestion(step, suggestion))}
              >
                {suggestion.left} = {suggestion.right} · {suggestion.score.toFixed(2)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function applySuggestion(step: DraftJoin, suggestion: BuilderSuggestion): DraftJoin {
  const nextKey = { left: suggestion.left, right: suggestion.right };
  const empty = step.keys.findIndex((key) => !key.left && !key.right);
  const keys =
    empty >= 0
      ? step.keys.map((key, index) => (index === empty ? nextKey : key))
      : step.keys.some((key) => key.left === nextKey.left && key.right === nextKey.right) || step.keys.length >= 8
        ? step.keys
        : [...step.keys, nextKey];
  return { ...step, keys, keyCoercion: suggestion.keyCoercion };
}

function PreviewTable({ preview }: { preview: BuilderPreview }) {
  return (
    <div className="space-y-2">
      <h3 className="text-[13px] font-medium">Preview</h3>
      <p className="text-[13px] text-muted-foreground">
        {preview.rows.length} of {preview.rowCount} {preview.rowCount === 1 ? "row" : "rows"}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr>
              {preview.columns.map((column) => (
                <th key={column.name} className="border-b border-border px-2 py-1 font-medium">
                  {column.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, index) => (
              <tr key={index}>
                {preview.columns.map((column) => (
                  <td key={column.name} className="border-b border-border px-2 py-1">
                    {cellText(row[column.name])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

