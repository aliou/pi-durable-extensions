# @aliou/pi-durable-activity-summary

Generate a durable activity summary after each answered agent run, with optional outcome classification. Read the latest activity or follow changes through `ActivitySummaryDoc`.

## Usage

Install the package in a pi-durable Harness registry. The host supplies models, providers, and credentials. Select the required summarization model and, when outcome classification is needed, a classifier available through the host's pi-ai `Models` registry.

```ts
import {
  createActivitySummaryExtension,
  ActivitySummaryDoc,
} from "@aliou/pi-durable-activity-summary";

registry.install(
  createActivitySummaryExtension({
    model: summaryModel,
  }),
);
```

By default, `model` also generates each run's outcome in a separate parallel call. Pass `classifier` to use a dedicated decision model instead. Pass `instructions` to replace the summarization conversation's complete system instructions.

```ts
const extension = createActivitySummaryExtension({
  model: summaryModel,
  classifier: outcomeClassifierModel,
  instructions: "Call set_summary once with a plain-text summary of at most 200 characters.",
});
```

Custom instructions must preserve the `set_summary` output contract. The tool schema enforces a plain string containing non-whitespace text and at most 200 characters after trimming. The extension does not parse prose responses or repair an incompatible custom contract.

```ts
const state = await harness.snapshot(ActivitySummaryDoc, conversation.id, context);
console.log(state?.latest);

const watch = await harness.watchDoc(ActivitySummaryDoc, conversation.id, context);
if (watch !== undefined) {
  console.log(watch.value.latest);
  watch.start(async (call) => {
    if (call.kind === "value") console.log(call.value.latest);
  });
}
```

The document must exist before attaching a watch. Scheduling creates it. Hosts that need a watch before the first answer can create it with `tx.doc(ActivitySummaryDoc, conversation.id)` in their conversation-creation transaction.

## Behavior

- `ActivitySummaryState` contains `latest`, `activeTaskId`, and `activeRunEntryId`. A stored activity contains `summary`, `runOutcome`, `at`, and the source run's final `runEntryId`.
- `runOutcome` describes the agent's work in the source run: `done`, `needs_input`, `failed`, or `partial`. It is `null` while outcome generation is pending or after it fails. It does not report whether summary generation succeeded.
- Every answered source run schedules one summary worker and one outcome worker in parallel, including answers with multiple tool-calling turns. The outcome worker uses the dedicated classifier when configured and the summary model otherwise. Unanswered runs do not trigger the `afterRun` hook. Summarization requests do not schedule workers themselves.
- A background coordinator owns both workers. A separate task-owned summarization conversation receives one embedded-run user message and only the `set_summary` tool.
- The transcript includes user text, assistant text, tool calls and tool results from the answered run in chronological order, within an 8,000-character source budget and at most 100 entries. XML metacharacters are escaped. Thinking and non-text content are excluded.
- The summary becomes visible as soon as generation succeeds, with `runOutcome: null` if outcome generation is still running. The outcome worker fills the outcome only for the same run.
- The latest activity stays visible while a replacement is generated. Only the active coordinator and its workers may change it. Launchers for older or already published runs are skipped, so delayed work cannot supersede a newer run.
- The extension submits one summarization request with a stable task-derived request ID. Its generation checkpoint, submission, and assistant entries remain available for inspection. The outcome worker's validated label is retained as its terminal task result.
- Summary failures preserve the previous activity. Classifier failures preserve a successful summary with `runOutcome: null`. Worker and coordinator failures remain inspectable in their task outcomes. No announcement or error is added to the source transcript.
- Recovery reuses the task-owned summarization conversation and its submission. The document keeps only its latest value and starts empty on forks.
