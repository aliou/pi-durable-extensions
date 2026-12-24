# @aliou/pi-durable-memory

Shared Markdown memory for agents. Each conversation gets a working copy of one shared store as ordinary files. Agents read and edit them with their own file and shell tools. The package synchronizes both sides, adds a note to the tool result when an edit is rejected, and puts a stable summary in the prompt. A second extension lets an agent the host defines keep the knowledge accurate.

## Usage

Create one memory controller per Harness storage, install both extensions, and select one of them for each agent.

```ts
import {
  createDreamingExtension,
  createMemoryController,
  createMemoryExtension,
} from "@aliou/pi-durable-memory";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";

const memory = createMemoryController({
  resolve: async ({ conversationId, env }, context) => {
    const settings = await readSettings(conversationId, context);
    return {
      store: new NodeExecutionEnv({ cwd: settings.memoryStore }),
      directory: settings.memoryDirectory,
    };
  },
  view: async (conversationId, context) => {
    const conversation = await harness.conversation(conversationId, context);
    if (conversation === undefined) throw new Error("Unknown conversation");
    return conversation.context(context);
  },
});

const Memory = createMemoryExtension(memory);
const Dreaming = createDreamingExtension(memory);
registry.install(Memory);
registry.install(Dreaming);

await conversation.configure({ extensions: [CodingTools, Memory] }, context);
```

An agent that names no extensions gets every installed one, so set the selection on each agent or in the Harness `settings.extensions`. An agent with both memory extensions is misconfigured: memory is not prepared for it until one is removed. The selection decides what an agent may write, so make it in host code, never from user input.

`resolve` may be synchronous or asynchronous. It runs before every model request:

| Setting | Meaning |
|---|---|
| `store` | `FileSystem` holding the shared files; its `cwd` is the store root. |
| `directory` | Normalized absolute path in the conversation's environment, the parent of its working copies. It must not contain the environment's `cwd` or overlap the store. |
| `workingCopyId` | Name of the working copy below `directory`. Defaults to the conversation id. |

`view` returns the conversation's current `ContextView`. It tells the extension when the Harness rebuilds the prompt header.

### Changing settings

Returning the same values, even in new objects, changes nothing. When the store, the directory or the id changes, pending edits are published to the old store first, then the conversation moves to a fresh copy and its prompt shows the new directory. Edits never move from one store to another.

If the old copy cannot be published, or `resolve` or the environment fails, the change does not happen. A copy that is already attached stays attached and keeps synchronizing with its store, so the agent can correct its files. The next request tries again.

### When memory is not ready

A memory problem never stops a tool or turns its success into a failure. Tools run and return their own result, with a note that gives the reason and says that changes in the memory directory may not have been saved. Every tool result carries the note until memory is ready, because the package cannot tell which commands touched the directory.

Memory is prepared only before a model request, when the environment is available and no tool is running. After a restart, tool calls left over from the interrupted round run without it, and what they write in the memory directory is discarded when the next request prepares a fresh copy.

Errors caught around a tool call are written with `console.error`. Failures to prepare memory also reach the Harness `onReport` callback.

Changing the store does not remove what the conversation already read. Use separate conversations for separate security domains.

## Working copies

```text
/srv/memory/acme/                   store
/home/me/project/.memory/1/         working copy of conversation 1
/home/me/project/.memory/2/         working copy of conversation 2
```

Each copy synchronizes with the store in both directions, and an accepted edit reaches the other copies at once. Conversations can use the same environment, project and store.

Return the same `workingCopyId` for several conversations to give them one directory on purpose, for example a parent and its subagents. The id can be any single directory name that does not start with a dot; to join a parent that uses the default, return `String(parentId)`. A shared copy has one store and one memory extension. To make a subagent read-only, restrict its tools. A rejected edit is reported to the conversation whose command was running. When several were, each of them is told and the message says that the edit may come from another one.

Conversation ids are unique within one Harness storage only. Harnesses with separate storage need separate `directory` values or prefixed ids.

Working copies prevent accidents, not access: an agent with a shell can reach other directories in its environment.

### Recovery

The store is the only durable copy. A working copy always starts from the current store, and nothing about it is recorded there. After a crash, edits that had not been synchronized and unresolved conflicts are gone.

The package marks the directories it creates and empties them when it uses them again. It refuses a directory that already holds other files. Do not keep anything else in a working copy; it is deleted on release.

## Shutdown

Close the Harness first, then the memory, then clean up the environments and stores you own:

```ts
await harness.close(context);
await memory.close(context);
await env.cleanup(context);
```

Closing the Harness does not close the memory. With scoped disposal, declare the memory before the Harness closes and let the scope end after it:

```ts
{
  await using memory = createMemoryController(options);
  const harness = await openHarness(memory);
  await serveUntilStopped(harness);
  await harness.close(context);
}
await env.cleanup(context);
```

`close` waits for running setup and synchronization, publishes pending edits, stops all watchers and deletes the working copies. It rejects when a write failed or an edit is still unpublished, such as an unresolved conflict. Those files stay in place and keep synchronizing, so you can correct them and call `close` again. Calling it again after success does nothing.

To drop one conversation while the Harness keeps running, call `memory.release(conversationId, context)` when it is idle. A shared copy stays until its last conversation is released. `release` fails like `close` when an edit is unpublished, and the copy stays attached. Nothing is needed between turns: a finished answer does not end a conversation.

Keep environments and stores usable until the memory is released or closed. The package never cleans them up.

## Files and permissions

| Path | Memory extension | Dreaming extension |
|---|---|---|
| `MEMORY.md` | edit, 150 lines at most | edit, 150 lines at most |
| `topics/**/*.md` | add and edit | add, edit, and remove within the budget |
| `daily/YYYY-MM-DD.md` | read | write, 40 lines at most |
| `preferences/**/*.md` | read | read |
| `.dream/state.json` | read | write, validated |

People edit preferences, and anything else, directly in the store. Other files, hidden files and symbolic links are not synchronized. An empty store is valid and stays empty until an agent writes something.

An edit that is not allowed is replaced with the stored version. An edit over a line limit stays in the working copy, unpublished, until it is shortened. Both are reported.

## Conflicts

When a file changed on both sides, neither version is overwritten and only that file stops synchronizing. The next tool result keeps its output and status and ends with a note:

```text
The command succeeded, but memory synchronization failed for topics/travel.md.
Your edits are preserved. Other command effects are unchanged. Do not rerun it.
Compare the stored version with your working file:
diff -u /home/me/project/.memory/1/.conflicts/topics/travel.md /home/me/project/.memory/1/topics/travel.md
Merge into the working file and save it to retry synchronization.
```

A command that failed on its own says so in the note. An edit made by a nested call is reported on the call the model made. Saving different content in the working file retries against the version shown in the comparison copy; if the store moved again, the conflict is reported again with the newer version.

Conflicts are detected from file content. They cannot reveal that an agent edited a current file based on something it read long ago, so the instructions tell agents to read a file again before each edit.

## Prompt

The prompt section holds instructions, the working directory, `MEMORY.md`, the newest three daily notes and the paths of preference files. Its text stays the same while files change, which keeps the provider's prompt cache valid. It is read again when the Harness rebuilds the prompt header, after a compaction or a reset, and when the working copy or store changes.

## Dreaming

The dreaming extension adds maintenance instructions and permissions to an agent you define. You choose its model, identity, schedule and evidence tools, and start it:

```ts
const dream = await harness.createConversation(
  {
    ownership: { kind: "ownerless" },
    agent: {
      model: maintenanceModel,
      extensions: [CodingTools, Dreaming, SessionReader],
      instructions: "You look after the knowledge of the gardening club.",
    },
  },
  context,
);
const run = await dream.submit(
  { type: "input", content: "Maintain the shared memory." },
  context,
);
await run.wait(context);
await memory.release(dream.id, context);
```

Use a new conversation for each run, and run one at a time per store. The agent works with its ordinary tools: it writes the daily note, verifies claims, corrects and merges topic files, removes redundant ones with `rm`, and saves `.dream/state.json` last.

When the conversation starts, the prompt lists up to 25 topic files to verify: files changed since they were last reviewed, then files never attempted, then those whose last attempt, successful or not, is oldest. It also gives the review cutoff and the removal budget of the run, 15% of the topic files and at least three. A rename counts as a removal. The budget is enforced when a removal is published.

### State

```json
{
  "lastRun": "2026-03-05T03:12:09.000Z",
  "checked": { "topics/roses.md": "2026-03-05T03:12:09.000Z" },
  "unverified": { "topics/soil.md": "2026-03-05T03:12:09.000Z" },
  "inventory": { "topics/roses.md": "<SHA-256>" }
}
```

| Field | Meaning |
|---|---|
| `lastRun` | Review cutoff of the last run, or `null`. |
| `checked` | Last successful check of each topic file. |
| `unverified` | Last attempt that could not verify the file. An earlier success stays in `checked`; a later success removes this entry. |
| `inventory` | Content hashes used to find changed files. Maintained by the extension; the agent leaves it out or unchanged. |

An invalid file, a date for a file that was not selected, or a check of a file someone else changed during the run is rejected with the reason in a note, and the stored version is restored. A stored file the extension cannot read is reported to the agent and never overwritten; a person has to repair or delete it. A missing file means no history.

An interrupted run keeps the edits that were accepted. Files it did not record stay eligible for the next run.

## Limits

- Edits are serialized within one controller. Against other writers, such as a person editing the store or a second host, versions are compared immediately before a file is replaced, but a write landing between that check and the rename can be lost. Run one controller per store when that matters.
- A failed write keeps the working file and is retried at the next tool call. If a watcher stops, the failure is reported and the watcher is restarted at the next tool call.
