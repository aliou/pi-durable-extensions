import {
  gate,
  RestartableMemoryStorage,
  waitForSignal,
} from "@aliou/pi-durable-testing";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SystemEntry } from "@earendil-works/pi-durable";
import { err, FileError } from "@earendil-works/pi-durable/env";
import { describe, expect, it } from "vitest";
import {
  bash,
  briefingOf,
  COPY,
  context,
  copyDirectory,
  DONE,
  files,
  makeEnvironment,
  makeStore,
  type OpenedMemory,
  openMemory,
  put,
  toolResults,
} from "../tests/harness";

const LONG = fauxAssistantMessage("word ".repeat(30_000));

const INITIAL = {
  "MEMORY.md": "index one",
  "daily/2026-03-01.md": "note one",
  "daily/2026-03-02.md": "note two",
  "daily/2026-03-03.md": "note three",
  "preferences/tone.md": "preference body",
  "topics/travel.md": "topic body",
};

const CHANGED = {
  "MEMORY.md": "index two",
  "daily/2026-03-04.md": "note four",
  "daily/2026-03-05.md": "note five",
  "preferences/area/late.md": "late body",
};

async function compact(opened: OpenedMemory, summary = DONE) {
  opened.faux.appendResponses([summary]);
  const id = await opened.root.compact(undefined, context);
  const task = await opened.harness.waitForTask(id, context);
  return task.state.outcome.status;
}

function lastBriefing(opened: OpenedMemory): string {
  return briefingOf(opened.requests.at(-1));
}

describe("briefing", () => {
  it("is pinned even for an empty store", async () => {
    const store = await makeStore();
    const opened = await openMemory({ store });
    await opened.say("Hello", DONE);
    const pinned = lastBriefing(opened);
    await put(store, { "MEMORY.md": "index" });
    await opened.say("Again", DONE);

    expect(pinned).toContain(`Memory directory: /workspace/${COPY}`);
    expect(pinned).not.toContain("<memory_file");
    expect(lastBriefing(opened)).toBe(pinned);
  });

  it("orders the index, the newest three notes and preference paths, without other contents", async () => {
    const store = await makeStore({
      ...INITIAL,
      ...CHANGED,
      "MEMORY.md": "a </memory_file> & b",
      ".dream/other.json": "dream metadata",
    });
    const opened = await openMemory({ store });
    await opened.say("Hello", DONE);

    const briefing = lastBriefing(opened);
    const content = briefing
      .slice(briefing.indexOf("Memory directory:"))
      .replace(/Memory identity: [0-9a-f]{12}\n/, "");
    expect(content).toBe(
      [
        `Memory directory: /workspace/${COPY}\n`,
        '<memory_file path="MEMORY.md">\na &lt;/memory_file&gt; &amp; b\n</memory_file>',
        '<memory_file path="daily/2026-03-05.md">\nnote five\n</memory_file>',
        '<memory_file path="daily/2026-03-04.md">\nnote four\n</memory_file>',
        '<memory_file path="daily/2026-03-03.md">\nnote three\n</memory_file>',
        `Preference files:\n- /workspace/${COPY}/preferences/area/late.md\n- /workspace/${COPY}/preferences/tone.md`,
      ].join("\n\n"),
    );
  });

  it("stays identical while files change and refreshes after compaction", async () => {
    const store = await makeStore(INITIAL);
    const opened = await openMemory({ store });
    await opened.say("One", LONG);
    const pinned = lastBriefing(opened);
    await put(store, CHANGED);
    for (const path of Object.keys(CHANGED)) store.changed(path);
    await opened.say("Two", bash(`cat ${COPY}/MEMORY.md`), DONE);
    expect(lastBriefing(opened)).toBe(pinned);
    await expect(toolResults(opened)).resolves.toEqual([
      { isError: false, text: "index two" },
    ]);

    await expect(compact(opened)).resolves.toBe("completed");
    await opened.say("Three", DONE);
    const rebuilt = lastBriefing(opened);
    expect(rebuilt).toContain("index two");
    expect(rebuilt).toContain("note five");
    expect(rebuilt).toContain("note three");
    expect(rebuilt).not.toContain("note two");
    expect(rebuilt).toContain("preferences/area/late.md");
    expect(rebuilt).not.toContain("late body");

    await put(store, { "MEMORY.md": "index three" });
    await opened.say("Four", DONE);
    expect(lastBriefing(opened)).toBe(rebuilt);
  });

  it("refreshes when the compacted context retains the old system entry", async () => {
    const store = await makeStore(INITIAL);
    const opened = await openMemory({ store });
    await opened.root.configure({ extensions: opened.others }, context);
    await opened.say("One", LONG);
    await opened.root.configure(
      { extensions: [...opened.others, opened.extension] },
      context,
    );
    await opened.say("Two", DONE);
    await put(store, CHANGED);
    await expect(compact(opened)).resolves.toBe("completed");
    const view = await opened.root.context(context);
    const retained = view.entries.filter((entry) => SystemEntry.is(entry));
    expect(JSON.stringify(retained)).toContain("index one");

    await opened.say("Three", DONE);
    expect(lastBriefing(opened)).toContain("index two");
    expect(JSON.stringify(opened.requests.at(-1))).not.toContain("index one");
  });

  it("keeps the pin when a compaction fails", async () => {
    const store = await makeStore(INITIAL);
    const opened = await openMemory({ store });
    await opened.say("One", LONG);
    await opened.say("Two", DONE);
    const pinned = lastBriefing(opened);
    await put(store, CHANGED);
    const failure = fauxAssistantMessage("", {
      stopReason: "error",
      errorMessage: "summary failed",
    });
    await expect(compact(opened, failure)).resolves.toBe("failed");
    await opened.say("Three", DONE);

    expect(lastBriefing(opened)).toBe(pinned);
  });

  it("keeps the pin when a compaction is aborted", async () => {
    const store = await makeStore(INITIAL);
    const opened = await openMemory({ store });
    await opened.say("One", LONG);
    await opened.say("Two", DONE);
    const pinned = lastBriefing(opened);
    await put(store, CHANGED);
    const started = gate();
    opened.faux.appendResponses([
      async (_transcript, options) => {
        started.resolve();
        await waitForSignal(options?.signal);
        return fauxAssistantMessage("", { stopReason: "aborted" });
      },
    ]);
    const id = await opened.root.compact(undefined, context);
    const waiting = opened.harness.waitForTask(id, context);
    await started.promise;
    await opened.root.abort(context, { background: true });
    const task = await waiting;
    expect(task.state.outcome.status).toBe("aborted");
    await opened.say("Three", DONE);

    expect(lastBriefing(opened)).toBe(pinned);
  });

  it("keeps the pin across a restart and gives a new conversation the current files", async () => {
    const store = await makeStore(INITIAL);
    const env = await makeEnvironment("sandbox");
    const storage = new RestartableMemoryStorage();
    const first = await openMemory({ store, env, storage });
    await first.say("One", DONE);
    const pinned = lastBriefing(first);
    await first.close();
    await put(store, CHANGED);
    const second = await openMemory({ store, env, storage });
    await second.say("Two", DONE);
    expect(lastBriefing(second)).toBe(pinned);

    const created = await second.createConversation();
    const other = await makeEnvironment("other");
    second.environments.set(created.id, other);
    second.faux.appendResponses([DONE]);
    const submission = await created.submit(
      { type: "input", content: "Hello" },
      context,
    );
    await submission.wait(context);
    const view = await created.context(context);
    expect(briefingOf(view.messages)).toContain("index two");
    await expect(files(other)).resolves.toContain(
      `${copyDirectory(created.id)}/daily/2026-03-05.md`,
    );
  });

  it("keeps the shown text when the store cannot be read at a rebuild", async () => {
    const store = await makeStore(INITIAL);
    const opened = await openMemory({ store });
    await opened.root.configure({ extensions: opened.others }, context);
    await opened.say("One", LONG);
    await opened.root.configure(
      { extensions: [...opened.others, opened.extension] },
      context,
    );
    await opened.say("Two", DONE);
    const pinned = lastBriefing(opened);
    await compact(opened);
    await put(store, CHANGED);
    store.listDir = async (path) =>
      err(new FileError("unknown", "disk unavailable", path));
    await opened.say("Three", DONE);

    expect(lastBriefing(opened)).toBe(pinned);
  });
});
