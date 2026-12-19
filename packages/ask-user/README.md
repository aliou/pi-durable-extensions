# @aliou/pi-durable-ask-user

Ask structured multiple-choice questions without tying the answer to a user interface. The question waits in durable storage until any host surface supplies the first valid answer.

## Usage

Install the extension in a pi-durable Harness registry. Hosts render `AskUserDoc` and deliver answers through `answer` or a channels responder.

```ts
import {
  answer,
  AskUserDoc,
  createAskUserExtension,
} from "@aliou/pi-durable-ask-user";

registry.install(
  createAskUserExtension({
    timeout: (input) => (input.questions.length > 1 ? 60_000 : undefined),
  }),
);
```

const state = await harness.snapshot(AskUserDoc, conversation.id, context);
const result = await answer(harness, conversation.id, {
  questionId,
  answers: [{
    question: "Which database?",
    header: "Database",
    selections: ["SQLite"],
  }],
  author: "web-user",
}, context);
```

The tool accepts one to four questions. Each has a header of at most 20 characters, two to four options, and single- or multi-select behavior. Answers contain one entry per question in the original order. Selections use option labels, `Other: custom text`, or `(none)` for an empty multi-select.

`answer` returns `accepted`, `duplicate`, `not_found`, or `invalid`. The first valid answer wins. Unknown questions return `not_found`; settled questions and signals that lose a delivery race return `duplicate`; malformed or mismatched answers return `invalid`.

## Questions document

`AskUserDoc` has kind `ask-user.questions`, conversation scope, latest-only history, and empty state on forks. Its `questions` record is keyed by question ID and stores the tool task ID, original questions, status, timestamps, and, when answered, answers and author.

Clients can watch pending questions and render them on any surface:

```ts
const watch = await harness.watchDoc(AskUserDoc, conversation.id, context);
watch?.start(async (call) => {
  if (call.kind === "value") render(call.value.questions);
});
```

A successful call returns `{ questions, answers }` as structured output. Aborting the call marks the question `cancelled`. A deadline marks it `expired` and returns `{ questions, answers: [], cancelled: true, expired: true }`. Late answers to either state return `duplicate`.

Pass `timeout` as a resolver when installing the extension. It receives the conversation's ID, the question batch, and the context, and returns the deadline in milliseconds or `undefined` for no deadline. Without a `timeout`, questions wait indefinitely. The model cannot change the deadline.

The resolver runs once, before the question is first stored, and the resolved deadline — or its absence — is kept in the stored question. A resumed call reuses the original deadline without running the resolver again, so changing the timeout between processes neither extends nor removes a pending question's deadline. A resolver failure ends the call as an error before the question is stored; recovery resolves again while nothing is stored.

A host can change its configuration source between questions without reinstalling the extension.

## Channels

`askUserResponder` accepts `ask-user:<questionId>` refs and an answers array as its value. It matches the pi-durable-channels `Responder` interface without depending on that package.

```ts
const hub = createChannelsHub({
  responders: [askUserResponder],
  adapters,
});
```

Recovery restores a pending question with its original deadline, even when the process stops before the first park is stored. An answer delivered before that park is consumed on recovery without asking the question again or extending its deadline.
