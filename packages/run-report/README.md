# @aliou/pi-durable-run-report

Generate a durable report for every answered agent run: a plain-text summary and a classified run outcome, each independently observable. Read the latest run's report through `snapshotLatestRunReport`, or any run's report through `RunReportDoc` with its final entry ID.

## Usage

Install the package in a pi-durable Harness registry. The host supplies models, providers, and credentials. Select the required summarization model and, when outcome classification is needed, a classifier available through the host's pi-ai `Models` registry.

```ts
import {
  createRunReportExtension,
  RunReportDoc,
  snapshotLatestRunReport,
} from "@aliou/pi-durable-run-report";

registry.install(
  createRunReportExtension({
    model: summaryModel,
  }),
);
```

By default, `model` also classifies each run's outcome in a separate parallel call. Pass `classifier` to use a dedicated decision model instead. Pass `instructions` to replace the summarization conversation's complete system instructions.

```ts
const extension = createRunReportExtension({
  model: summaryModel,
  classifier: outcomeClassifierModel,
  instructions: "Call set_summary once with a plain-text summary of at most 200 characters.",
});
```

Custom instructions must preserve the `set_summary` output contract. The tool schema enforces a plain string containing non-whitespace text and at most 200 characters after trimming. The extension does not parse prose responses or repair an incompatible custom contract.

## Reading reports

Each answered run stores its report in the `RunReportDoc` document family, keyed by the run's final entry ID. A conversation-level `LatestRunReportDoc` pointer identifies the newest launched run. `snapshotLatestRunReport` reads the pointer and then the corresponding family document:

```ts
const latest = await snapshotLatestRunReport(harness, conversation.id, context);
console.log(latest?.summary, latest?.outcome);
```

A historical read uses `RunReportDoc` directly with the run's final entry ID:

```ts
const report = await harness.snapshot(
  RunReportDoc,
  conversation.id,
  String(runEntryId),
  context,
);
```

`snapshotLatestRunReport` returns `undefined` when no run has launched. A new run becomes latest at launch, so its pending report replaces the previous run in latest-report reads; older reports remain readable through the family.

## Behavior

- `RunReportState` holds a `summary` and an `outcome`, each a `GenerationState`: `pending`, `completed` with a value, or `failed`. The two fields settle independently: a successful outcome is visible when summary generation fails, and a successful summary is visible when classification fails.
- The summary value is `{ text, generatedAt }`. The outcome value is the agent's work result: `done`, `needs_input`, `failed`, or `partial`. It does not report whether Durable or the model call executed successfully.
- Every answered source run schedules one summary worker and one outcome worker in parallel, including answers with multiple tool-calling turns. The outcome worker uses the dedicated classifier when configured and the summary model otherwise. Unanswered runs do not trigger the `afterRun` hook. Summarization requests do not schedule workers themselves.
- A background parent owns both workers and settles any still-pending report field as `failed` after they terminate, covering faulted and orphaned workers that cannot publish their own state. Workers write only their own run's document and never move the latest pointer.
- Concurrent runs are isolated by their per-run documents. An older run finishing after a newer one stores its own historical report; the pointer only moves forward, so a delayed launch cannot supersede a newer run in latest reads.
- A separate task-owned summarization conversation receives one embedded-run user message and only the `set_summary` tool. The transcript includes user text, assistant text, tool calls and tool results from the answered run in chronological order, within an 8,000-character source budget and at most 100 entries. XML metacharacters are escaped. Thinking and non-text content are excluded.
- Detailed errors remain in the worker task outcomes. The public report exposes only the three generation states. No announcement or error is added to the source transcript.
- Recovery reuses the task-owned summarization conversation and its submission. Documents keep only their latest value and start empty on forks.
