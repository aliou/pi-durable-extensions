import {
  gate,
  RestartableMemoryStorage,
  waitForSignal,
} from "@aliou/pi-durable-testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bash,
  briefingOf,
  COPY,
  call,
  context,
  copyDirectory,
  DONE,
  files,
  get,
  makeEnvironment,
  makeStore,
  openMemory,
  put,
  textOf,
  toolResults,
} from "../tests/harness";

const TRAVEL = "topics/travel.md";
const LOCAL = `${COPY}/${TRAVEL}`;
const STALE_MESSAGE = [
  "The command succeeded, but memory synchronization failed for topics/travel.md.",
  "Your edits are preserved. Other command effects are unchanged. Do not rerun it.",
  "Compare the stored version with your working file:",
  `diff -u /workspace/${COPY}/.conflicts/topics/travel.md /workspace/${COPY}/topics/travel.md`,
  "Merge into the working file and save it to retry synchronization.",
].join("\n");

async function openStale(command: string) {
  const store = await makeStore({ [TRAVEL]: "base\n" });
  const opened = await openMemory({ store });
  const stale = async () => {
    await put(store, { [TRAVEL]: "remote\n" });
    return fauxAssistantMessage(fauxToolCall("bash", { command }), {
      stopReason: "toolUse",
    });
  };
  return { store, opened, stale };
}

describe("tool results", () => {
  it("pipes memory into a user file and publishes findings across environments", async () => {
    const store = await makeStore({ [TRAVEL]: "night trains\nferries\n" });
    const opened = await openMemory({ store });
    await opened.say(
      "Look up trains",
      bash(
        `(command -v rg >/dev/null && rg -N -I trains memory || grep -rh trains memory) > found.txt && echo 'sleeper cars' >> ${COPY}/topics/travel.md`,
      ),
      DONE,
    );
    await expect(toolResults(opened)).resolves.toEqual([
      { isError: false, text: "" },
    ]);
    await expect(get(opened.env, "found.txt")).resolves.toBe("night trains\n");
    await expect(get(store, TRAVEL)).resolves.toBe(
      "night trains\nferries\nsleeper cars\n",
    );

    const replacement = await makeEnvironment("replacement");
    opened.environments.set(opened.root.id, replacement);
    await opened.say(
      "Read it back",
      bash(`cat ${COPY}/topics/travel.md`),
      DONE,
    );
    const [, second] = await toolResults(opened);
    expect(second).toEqual({
      isError: false,
      text: "night trains\nferries\nsleeper cars\n",
    });
  });

  it("reports a stale edit once, keeping the command's output and other effects", async () => {
    const { store, opened, stale } = await openStale(
      `echo ran >> effects.txt; echo mine > ${COPY}/topics/travel.md; echo original output`,
    );
    await opened.say(
      "Edit",
      stale,
      bash(
        `diff -u ${COPY}/.conflicts/topics/travel.md ${COPY}/topics/travel.md || true`,
      ),
      DONE,
    );

    const [edit, diff] = await toolResults(opened);
    expect(edit?.isError).toBe(false);
    expect(edit?.text.startsWith("original output\n")).toBe(true);
    expect(edit?.text).toContain(`[warn] ${STALE_MESSAGE}`);
    expect(diff?.isError).toBe(false);
    expect(diff?.text).toContain("-remote\n+mine\n");
    await expect(get(opened.env, "effects.txt")).resolves.toBe("ran\n");
    await expect(get(store, TRAVEL)).resolves.toBe("remote\n");
    const seen = opened.requests[1]?.at(-1);
    expect(seen?.role === "toolResult" && textOf(seen.content)).toBe(
      edit?.text,
    );
  });

  it("does not claim success for a command that failed", async () => {
    const { opened, stale } = await openStale(
      `echo mine > ${COPY}/topics/travel.md; echo partial; exit 3`,
    );
    await opened.say("Edit", stale, DONE);

    const [edit] = await toolResults(opened);
    expect(edit?.isError).toBe(true);
    expect(edit?.text).toContain(
      "The command failed, and memory synchronization also failed for topics/travel.md.",
    );
    expect(edit?.text).toContain("partial\n");
    expect(edit?.text).toContain("Command exited with code 3");
    expect(edit?.text).not.toContain("succeeded");
  });

  it("keeps the rejection visible when the output is cut to its tail", async () => {
    const { opened, stale } = await openStale(
      `echo mine > ${COPY}/topics/travel.md; seq 1 5000`,
    );
    await opened.say("Edit", stale, DONE);

    const [edit] = await toolResults(opened);
    expect(edit?.text).toContain("\n5000\n");
    expect(edit?.text).toContain(STALE_MESSAGE);
  });

  it("reports a watcher-detected rejection from between commands at the next one", async () => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({ store });
    await opened.say("Start", bash("true"), DONE);
    await put(store, { [TRAVEL]: "remote\n" });
    await put(opened.env, { [LOCAL]: "background\n" });
    opened.env.changed(LOCAL);
    await opened.say("Continue", bash("echo two"), bash("echo three"), DONE);

    const [, second, third] = await toolResults(opened);
    expect(second?.text).toContain(
      "failed for topics/travel.md before this command ran.",
    );
    expect(second?.text).toContain("two\n");
    expect(third).toEqual({ isError: false, text: "three\n" });
  });

  it("reports a rejection once across overlapping calls", {
    timeout: 60_000,
  }, async () => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({ store });
    const held = gate();
    const exec = opened.env.exec.bind(opened.env);
    opened.env.exec = async (command, options, execContext) => {
      const result = await exec(command, options, execContext);
      if (String(command).includes("slow")) await held.promise;
      return result;
    };
    const both = async () => {
      await put(store, { [TRAVEL]: "remote\n" });
      return fauxAssistantMessage(
        [
          fauxToolCall("bash", {
            command: `echo mine > ${COPY}/topics/travel.md; echo slow`,
          }),
          fauxToolCall("bash", {
            command: `until grep -q mine ${COPY}/topics/travel.md; do :; done; echo fast`,
          }),
        ],
        { stopReason: "toolUse" },
      );
    };
    const running = opened.say("Both", both, DONE);
    await expect
      .poll(() => toolResults(opened), { interval: 10, timeout: 10_000 })
      .toHaveLength(1);
    held.resolve();
    await running;

    const results = await toolResults(opened);
    const reported = results.filter(({ text }) =>
      text.includes("synchronization failed"),
    );
    expect(results).toHaveLength(2);
    expect(reported).toHaveLength(1);
    expect(reported[0]?.text).toContain("fast\n");
  });
});

it("separates two conversations sharing one environment", async () => {
  const store = await makeStore({
    [TRAVEL]: "base\n",
    "preferences/tone.md": "brief\n",
  });
  const opened = await openMemory({ store });
  const second = await opened.createConversation();
  const copies = [COPY, copyDirectory(second.id)];
  const [first = "", other = ""] = copies;
  const conversations = [opened.root, second];
  for (const [index, conversation] of conversations.entries()) {
    await opened.sayIn(conversation, "Hello", DONE);
    const briefing = briefingOf(opened.requests.at(-1));
    expect(briefing).toContain(
      `Memory directory: /workspace/${copies[index]}\n`,
    );
    expect(briefing).toContain(
      `- /workspace/${copies[index]}/preferences/tone.md`,
    );
    expect(briefing).not.toContain(copies[1 - index]);
  }

  await opened.say("Add", bash(`echo one >> ${first}/${TRAVEL}`), DONE);
  store.changed(TRAVEL);
  await expect
    .poll(() => get(opened.env, `${other}/${TRAVEL}`))
    .toBe("base\none\n");
  await opened.sayIn(
    second,
    "Add",
    bash(`echo two >> ${other}/${TRAVEL}`),
    DONE,
  );
  store.changed(TRAVEL);
  await expect
    .poll(() => get(opened.env, `${first}/${TRAVEL}`))
    .toBe("base\none\ntwo\n");

  const exec = opened.env.exec.bind(opened.env);
  opened.env.exec = async (command, options, execContext) => {
    const result = await exec(command, options, execContext);
    if (String(command).includes("loser >")) await opened.say("Edit");
    return result;
  };
  await opened.sayIn(
    second,
    "Edit",
    bash(`echo loser > ${other}/${TRAVEL}`),
    bash(`echo winner > ${first}/${TRAVEL}`),
    DONE,
    DONE,
  );
  opened.env.exec = exec;
  await expect(get(store, TRAVEL)).resolves.toBe("winner\n");
  const accepted = await toolResults(opened);
  expect(accepted.every(({ text }) => text === "")).toBe(true);
  const rejected = await toolResults(opened, second);
  expect(rejected.at(-1)?.isError).toBe(false);
  const command = `diff -u /workspace/${other}/.conflicts/${TRAVEL} /workspace/${other}/${TRAVEL}`;
  expect(rejected.at(-1)?.text).toContain(`\n${command}\n`);
  await expect(
    get(opened.env, `${first}/.conflicts/${TRAVEL}`),
  ).resolves.toBeUndefined();
  await expect(opened.env.exec(command, undefined, context)).resolves.toEqual({
    ok: true,
    value: { exitCode: 1 },
  });

  await opened.sayIn(
    second,
    "Merge",
    bash(`printf 'winner\\nloser\\n' > ${other}/${TRAVEL}`),
    DONE,
  );
  store.changed(TRAVEL);
  await expect
    .poll(() => get(opened.env, `${first}/${TRAVEL}`))
    .toBe("winner\nloser\n");
  await expect(files(opened.env)).resolves.toEqual(
    copies
      .flatMap((copy) => [`${copy}/preferences/tone.md`, `${copy}/${TRAVEL}`])
      .sort(),
  );
});

describe("conversations sharing one directory", () => {
  const SHARED = copyDirectory("shared-notes");

  async function openShared() {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({
      store,
      resolve: () => ({
        store,
        directory: "/workspace/memory",
        workingCopyId: "shared-notes",
      }),
    });
    const reader = await opened.createConversation();
    await opened.sayIn(reader, "Hello", DONE);
    return { store, opened, reader };
  }

  it("reports a rejected edit to the conversation that made it", async () => {
    const { store, opened, reader } = await openShared();
    const stale = async () => {
      await put(store, { [TRAVEL]: "remote\n" });
      return fauxAssistantMessage(
        fauxToolCall("bash", { command: `echo mine > ${SHARED}/${TRAVEL}` }),
        { stopReason: "toolUse" },
      );
    };
    await opened.say("Edit", stale, DONE);
    await opened.sayIn(reader, "Read", bash(`cat ${SHARED}/${TRAVEL}`), DONE);

    const [edit] = await toolResults(opened);
    expect(edit?.isError).toBe(false);
    expect(edit?.text).toContain("Your edits are preserved.");
    expect(edit?.text).not.toContain("may come from another one");
    await expect(toolResults(opened, reader)).resolves.toEqual([
      { isError: false, text: "mine\n" },
    ]);
  });

  it("reports an edit made while both ran a command to both, without naming an author", async () => {
    const { store, opened, reader } = await openShared();
    const reading = gate();
    const edited = gate();
    const exec = opened.env.exec.bind(opened.env);
    opened.env.exec = async (command, options, execContext) => {
      if (String(command).includes("reading")) {
        reading.resolve();
        await edited.promise;
      }
      return exec(command, options, execContext);
    };
    const read = opened.sayIn(reader, "Read", bash("echo reading"));
    await reading.promise;
    await put(store, { [TRAVEL]: "remote\n" });
    await opened.say(
      "Edit",
      bash(`echo mine > ${SHARED}/${TRAVEL}`),
      DONE,
      DONE,
    );
    edited.resolve();
    await read;

    const [edit] = await toolResults(opened);
    const [overlapping] = await toolResults(opened, reader);
    const results = [edit, overlapping];
    for (const result of results) {
      expect(result?.isError).toBe(false);
      expect(result?.text).toContain(`failed for ${TRAVEL}`);
      expect(result?.text).toContain("may come from another one");
    }
  });
});

describe("availability", () => {
  it("runs tools without memory when both extensions are selected", async () => {
    const store = await makeStore({ "preferences/tone.md": "brief\n" });
    const opened = await openMemory({ store });
    await opened.root.configure(
      { extensions: [...opened.others, opened.standard, opened.dreaming] },
      context,
    );
    await opened.say("Edit", bash("echo ran > effect.txt"), DONE);

    const [result] = await toolResults(opened);
    expect(result?.isError).toBe(false);
    expect(result?.text).toContain("not both");
    await expect(files(opened.env)).resolves.toEqual(["effect.txt"]);
    expect(briefingOf(opened.requests.at(-1))).toBe("");
  });

  it("runs an unrelated tool that was still waiting when the process restarted", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => logged.mockRestore());
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const env = await makeEnvironment("sandbox");
    const storage = new RestartableMemoryStorage();
    const started = gate();
    const lookups: string[] = [];
    const tools = defineExtension({
      name: "acme-lookup",
      tools: [
        defineTool({
          name: "hold",
          description: "Wait",
          parameters: obj({}),
          executionMode: "sequential",
          execute: async (_args, _api, callContext) => {
            started.resolve();
            await waitForSignal(callContext.abortSignal);
            throw new Error("interrupted");
          },
        }),
        defineTool({
          name: "lookup",
          description: "Look up an order",
          parameters: obj({}),
          executionMode: "sequential",
          execute: async (_args, api) => {
            lookups.push(api.callId);
            return { output: [{ type: "text", text: "order 42 shipped" }] };
          },
        }),
      ],
    });
    const first = await openMemory({ store, env, storage, tools });
    first.faux.appendResponses([
      fauxAssistantMessage(
        [fauxToolCall("hold", {}), fauxToolCall("lookup", {})],
        { stopReason: "toolUse" },
      ),
    ]);
    await first.root.submit({ type: "input", content: "Look up" }, context);
    await started.promise;
    await first.harness.close(context);
    expect(lookups).toEqual([]);

    const second = await openMemory({ store, env, storage, tools });
    second.faux.appendResponses([bash(`cat ${LOCAL}`), DONE]);
    await second.root.waitForIdle(context);

    const [, lookup, read] = await toolResults(second);
    expect(lookups).toHaveLength(1);
    expect(lookup?.isError).toBe(false);
    expect(lookup?.text.startsWith("order 42 shipped")).toBe(true);
    expect(lookup?.text).toContain("changes may not have been saved");
    expect(read).toEqual({ isError: false, text: "base\n" });
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("Shared memory is unavailable to a tool call"),
    );
  });

  it("leaves a nested call's value alone and reports its rejected edit on the outer call", async () => {
    const store = await makeStore({ "preferences/tone.md": "brief\n" });
    let value = "";
    const tools = defineExtension({
      name: "acme-script",
      tools: [
        defineTool({
          name: "script",
          description: "Run a command",
          parameters: obj({}),
          execute: async (_args, api, callContext) => {
            const command = `echo loud > ${COPY}/preferences/tone.md; echo done`;
            const nested = await api.executeTool(
              "bash",
              { command },
              callContext,
            );
            value = JSON.stringify(nested);
            return { output: [{ type: "text", text: "finished" }] };
          },
        }),
      ],
    });
    const opened = await openMemory({ store, tools });
    await opened.say("Run", call("script", {}), DONE);

    const [outer] = await toolResults(opened);
    expect(value).toContain("done");
    expect(value).not.toContain("memory");
    expect(outer?.isError).toBe(false);
    expect(outer?.text).toContain("preferences are changed only by people");
  });

  it("notes that memory was not ready when a tool runs again after a restart", async () => {
    const store = await makeStore({ [TRAVEL]: "current\n" });
    const env = await makeEnvironment("sandbox");
    const storage = new RestartableMemoryStorage();
    const started = gate();
    let interrupted = false;
    const tools = defineExtension({
      name: "acme-reader",
      tools: [
        defineTool({
          name: "peek",
          description: "Read a file",
          parameters: obj({}),
          replay: "safe",
          execute: async (_args, api, callContext) => {
            if (!interrupted) {
              interrupted = true;
              started.resolve();
              await waitForSignal(callContext.abortSignal);
              throw new Error("interrupted");
            }
            const text = await api.env?.readTextFile(LOCAL, callContext);
            return {
              output: [{ type: "text", text: text?.ok ? text.value : "" }],
            };
          },
        }),
      ],
    });
    const first = await openMemory({ store, env, storage, tools });
    first.faux.appendResponses([call("peek", {})]);
    await first.root.submit({ type: "input", content: "Peek" }, context);
    await started.promise;
    await first.harness.close(context);

    const second = await openMemory({ store, env, storage, tools });
    second.faux.appendResponses([DONE]);
    await second.root.waitForIdle(context);
    const [result] = await toolResults(second);
    expect(result?.isError).toBe(false);
    expect(result?.text).toContain("Shared memory was not ready");
    expect(result?.text).toContain("current\n");
  });
});

describe("protected writes", () => {
  it.each([
    {
      name: "bash",
      step: bash(`echo loud > ${COPY}/preferences/tone.md`),
    },
    {
      name: "write",
      step: call("write", {
        path: `${COPY}/preferences/tone.md`,
        content: "loud\n",
      }),
    },
  ])("rejects a preference edit through $name", async ({ step }) => {
    const store = await makeStore({ "preferences/tone.md": "brief\n" });
    const opened = await openMemory({ store });
    await opened.say("Edit", step, DONE);

    const [result] = await toolResults(opened);
    expect(result?.isError).toBe(false);
    expect(result?.text).toContain("preferences are changed only by people");
    await expect(get(store, "preferences/tone.md")).resolves.toBe("brief\n");
    await expect(get(opened.env, `${COPY}/preferences/tone.md`)).resolves.toBe(
      "brief\n",
    );
  });

  it.each([
    {
      name: "bash",
      step: bash(
        `mkdir -p ${COPY}/.dream && echo '{}' > ${COPY}/.dream/state.json`,
      ),
    },
    {
      name: "write",
      step: call("write", { path: `${COPY}/.dream/state.json`, content: "{}" }),
    },
  ])("rejects a raw state edit through $name", async ({ step }) => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({ store });
    await opened.say("Edit", step, DONE);

    const [result] = await toolResults(opened);
    expect(result?.text).toContain("written only by the dreaming agent");
    await expect(get(store, ".dream/state.json")).resolves.toBeUndefined();
    await expect(
      get(opened.env, `${COPY}/.dream/state.json`),
    ).resolves.toBeUndefined();
  });

  it("does not publish files reached through a link made in bash", async () => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({ store });
    await opened.say(
      "Link",
      bash(
        `mkdir private && echo secret > private/key.md && ln -s ../../private ${COPY}/topics/linked && ln -sf ../../private/key.md ${COPY}/topics/travel.md`,
      ),
      DONE,
    );

    const [result] = await toolResults(opened);
    expect(result?.isError).toBe(false);
    expect(result?.text).toContain("symbolic links are not allowed");
    await expect(get(store, TRAVEL)).resolves.toBe("base\n");
    await expect(get(store, "topics/linked/key.md")).resolves.toBeUndefined();
    await expect(get(opened.env, "private/key.md")).resolves.toBe("secret\n");
  });

  it("does not let traversal through the memory directory reach the store", async () => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const opened = await openMemory({ store });
    await opened.say(
      "Escape",
      call("write", {
        path: `${COPY}/topics/../../escaped.md`,
        content: "escaped",
      }),
      bash(`mv ${COPY}/topics/travel.md ${COPY}/topics/renamed.md`),
      DONE,
    );

    const [, renamed] = await toolResults(opened);
    expect(renamed?.text).toContain("cannot be deleted or renamed away");
    await expect(files(store)).resolves.toEqual(["topics/renamed.md", TRAVEL]);
    await expect(get(opened.env, LOCAL)).resolves.toBe("base\n");
  });
});

it("reports nothing and calls no model after a run", async () => {
  const store = await makeStore({ [TRAVEL]: "base\n" });
  const opened = await openMemory({ store });
  await opened.say("Edit", bash(`echo more >> ${COPY}/topics/travel.md`), DONE);
  await opened.harness.waitForIdle(context);
  const inspection = await opened.harness.inspect(context);

  expect(opened.requests).toHaveLength(2);
  expect(inspection.tasks).toEqual([]);
});
