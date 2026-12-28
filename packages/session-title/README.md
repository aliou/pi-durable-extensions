# @aliou/pi-durable-session-title

Generate a durable conversation title after the first successful agent answer. Read the latest title or follow changes through `SessionTitleDoc`.

## Usage

Install the package in a pi-durable Harness registry. The host supplies models, providers, and credentials.

The extension takes one configuration resolver. It runs when the first title is admitted, inside the admission transaction for the source conversation, and receives the source conversation's ID and the transaction. Fixed choices use a constant resolver; without a resolved `model`, the naming conversation uses the source conversation's agent model:

```ts
import {
  createSessionTitleExtension,
  SessionTitleDoc,
} from "@aliou/pi-durable-session-title";

registry.install(createSessionTitleExtension());

registry.install(
  createSessionTitleExtension((input, context) =>
    readConfiguration(input.conversationId, input.tx, context),
  ),
);
```

A host can change its configuration source between conversations without reinstalling the extension. The resolved model is captured in the generation input, so a title keeps its original model through retries and recovery, including a restart with different options after admission.

The resolver may also supply `instructions` for the naming conversation. Without them, it uses the extension's default instructions, which tell the naming agent to call `set_title` exactly once with a concise title. Instructions that resolve to an empty or blank string fail the admission with a failed launch outcome and write nothing. Custom instructions are captured in the generation input like the model and keep their value through retries and recovery.

If the resolver throws, the admission fails and writes nothing: no document, no active task, no naming conversation. Recovery resolves the configuration again.

```ts
const state = await harness.snapshot(SessionTitleDoc, conversation.id, context);
console.log(state?.title);

const watch = await harness.watchDoc(SessionTitleDoc, conversation.id, context);
if (watch !== undefined) {
  console.log(watch.value.title);
  watch.start(async (call) => {
    if (call.kind === "value") console.log(call.value.title);
  });
}
```

The document must exist before attaching a watch. Scheduling creates it. Hosts that need a watch before the first answer can create it with `tx.doc(SessionTitleDoc, conversation.id)` in their conversation-creation transaction.

## Behavior

- `SessionTitleState` contains `{ title: string | null, activeTaskId: TaskId | null }`.
- The title stays visible while a replacement is generated. Only the active task may change it.
- A background task owns a separate naming conversation with one embedded-transcript user message and only the `set_title` tool.
- The transcript includes the opening user request and recent user and assistant text from the same run in chronological order, within a combined 8,000-character source budget. Opening and recent windows each contain at most 100 entries. XML metacharacters are escaped. Tool output, thinking, and non-text content are excluded.
- Titles contain non-whitespace text and at most 80 characters after trimming.
- The extension submits one naming request with a stable task-derived request ID. It uses the host's generation defaults and does not choose fallback models.
- Failures preserve the title and record a failed task outcome. The naming conversation and submission remain available for inspection. No announcement or error is added to the source transcript.
- Automatic scheduling runs only after the first successful agent answer. Later answers do not trigger generation, including after a naming failure. The task flow supports replacing an existing title without changing this scheduling policy.
- Recovery reuses the task-owned naming conversation and its submission. The document keeps only its latest value and starts empty on forks.

Consumers can combine the title with their own execution state or stored transcripts. This extension does not report protocols, search, or index conversations.
