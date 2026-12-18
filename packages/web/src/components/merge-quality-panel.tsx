import type { MergeQuality, MergeSideQuality, MergeStepReport } from "@dash/core";

/** The quality facts for one merge. Use this next to a merge preview. */
export function MergeQualityPanel({ quality, saved = false }: { quality: MergeQuality; saved?: boolean }) {
  const { guard } = quality;
  const steps = quality.steps ?? [];
  return (
    <section aria-label="Merge quality" className="card space-y-3 p-4">
      <h3 className="text-[13px] font-medium">Merge quality</h3>
      {guard.blocked ? (
        <div role="status" className="space-y-1 rounded-md border border-border bg-surface px-3 py-2 text-[13px]">
          {guard.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
          {saved ? null : <p>Save waits until you agree.</p>}
        </div>
      ) : null}
      {steps.length > 0 ? steps.map((step) => <StepFacts key={step.name} step={step} />) : <JoinFacts quality={quality} />}
    </section>
  );
}

function StepFacts({ step }: { step: MergeStepReport }) {
  return (
    <section aria-label={`Step ${step.name}`} className="space-y-2">
      <h4 className="text-[13px] font-medium">{step.name}</h4>
      {step.op === "union" && step.union ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] lg:grid-cols-4">
          <Fact label="Output rows">{String(step.union.outputRows)}</Fact>
          <Fact label="Dropped rows">{String(step.union.droppedRows)}</Fact>
          <Fact label="Inputs" wide>
            {step.union.inputs.map((input) => `${input.name} ${input.rows}`).join(", ")}
          </Fact>
        </dl>
      ) : step.join ? (
        <JoinFacts quality={step.join} />
      ) : null}
    </section>
  );
}

function JoinFacts({ quality }: { quality: MergeQuality }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] lg:grid-cols-4">
      <Fact label="Match">{pair(percentText(quality.left.matchPercent), percentText(quality.right.matchPercent))}</Fact>
      <Fact label="Unmatched rows">{pair(String(quality.left.unmatchedRows), String(quality.right.unmatchedRows))}</Fact>
      <Fact label="Keys">{pair(keyText(quality.left), keyText(quality.right))}</Fact>
      <Fact label="Duplicate keys">{pair(String(quality.left.duplicateKeys), String(quality.right.duplicateKeys))}</Fact>
      <Fact label="Null keys">{pair(String(quality.left.nullKeys), String(quality.right.nullKeys))}</Fact>
      <Fact label="Empty keys">{pair(String(quality.left.emptyKeys), String(quality.right.emptyKeys))}</Fact>
      <Fact label="Fan-out">{ratioText(quality.fanOut)}</Fact>
      <Fact label="Max matches">{String(quality.maxMatchesPerKey)}</Fact>
      {quality.left.unmatchedKeys.length > 0 || quality.right.unmatchedKeys.length > 0 ? (
        <Fact label="Unmatched keys" wide>
          {pair(keySample(quality.left), keySample(quality.right))}
        </Fact>
      ) : null}
    </dl>
  );
}

function Fact({ label, children, wide }: { label: string; children: string; wide?: boolean }) {
  return (
    <div className={wide ? "col-span-2 lg:col-span-4" : undefined}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words">{children}</dd>
    </div>
  );
}

function pair(left: string, right: string): string {
  return `A ${left} · B ${right}`;
}

function percentText(value: number | null): string {
  if (value === null) return "No rows";
  return `${value}%`;
}

function ratioText(value: number | null): string {
  if (value === null) return "No rows";
  return String(Math.round(value * 1000) / 1000);
}

function keyText(side: MergeSideQuality): string {
  const keyWord = side.distinctKeys === 1 ? "key" : "keys";
  const rowWord = side.rows === 1 ? "row" : "rows";
  return `${side.distinctKeys} ${keyWord}, ${side.rows} ${rowWord}`;
}

function keySample(side: MergeSideQuality): string {
  if (side.unmatchedKeys.length === 0) return "none";
  return side.unmatchedKeys.join(", ");
}
