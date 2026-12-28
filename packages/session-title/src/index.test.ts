import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { AssistantEntry, defineDoc } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import {
  gate,
  idle,
  launch,
  namingConversations,
  namingModel,
  openHarness,
  RestartableMemoryStorage,
  state,
  stopTool,
  submit,
  tasks,
  titleCall,
  waitForSignal,
} from "../tests/testing";
import { SessionTitleDoc } from "./index";
import { SOURCE_CHAR_LIMIT } from "./prompt";

describe("session title", () => {
  it.each([null, "Stored title"])(
    "preserves the stored title during document migration: %s",
    async (title) => {
      const stored = defineDoc({
        kind: "session-title.state",
        version: 1,
        scope: "conversation",
        history: "latest",
        fork: "initial",
        initial: () => ({
          status: "ready",
          title,
          source: "generated",
          taskId: null,
          attempts: 1,
        }),
        checkpointWhen: () => false,
      });
      const opened = await openHarness([]);
      try {
        await opened.root.commit(async (tx) => {
          await tx.doc(stored, opened.root.id);
        }, context);
        await expect(state(opened)).resolves.toEqual({
          title,
          activeTaskId: null,
        });
      } finally {
        await opened.harness.close(context);
      }
    },
  );

  it("waits for the first successful source answer", async () => {
    const opened = await openHarness([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Source failed",
      }),
      fauxAssistantMessage("Successful answer"),
      titleCall("Successful session"),
    ]);
    try {
      await submit(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toBeUndefined();
      await submit(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toEqual({
        title: "Successful session",
        activeTaskId: null,
      });
      expect(opened.faux.state.callCount).toBe(3);
    } finally {
      await opened.harness.close(context);
    }
  });

  it("ignores earlier answers within the same continued run", async () => {
    const opened = await openHarness([
      titleCall("Tool title"),
      fauxAssistantMessage("First answer"),
      fauxAssistantMessage("Follow-up answer"),
      titleCall("Generated title"),
    ]);
    try {
      const first = await opened.root.submit(
        { type: "input", content: "First question" },
        context,
      );
      const followUp = await opened.root.submit(
        {
          type: "input",
          content: "Follow-up question",
          whenBusy: "followUp",
        },
        context,
      );
      await Promise.all([first.wait(context), followUp.wait(context)]);
      await idle(opened);
      await expect(state(opened)).resolves.toEqual({
        title: "Generated title",
        activeTaskId: null,
      });
      await expect(tasks(opened)).resolves.toHaveLength(1);
    } finally {
      await opened.harness.close(context);
    }
  });

  it("scans beyond the newest page for an earlier answer", async () => {
    const opened = await openHarness([fauxAssistantMessage("Later answer")]);
    try {
      await opened.root.submit(
        {
          type: "write",
          entry: {
            kind: AssistantEntry.kind,
            model: [fauxAssistantMessage("Earlier answer")],
          },
        },
        context,
      );
      for (let index = 0; index < 100; index++) {
        await opened.root.submit(
          {
            type: "write",
            entry: {
              kind: "test.transcript",
              model: [{ role: "user", content: `Note ${index}`, timestamp: 0 }],
            },
          },
          context,
        );
      }
      await submit(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toBeUndefined();
      await expect(tasks(opened)).resolves.toHaveLength(0);
    } finally {
      await opened.harness.close(context);
    }
  });

  it("keeps the opening request when the answer exceeds the source budget", async () => {
    let prompt = "";
    const opened = await openHarness([
      fauxAssistantMessage("x".repeat(SOURCE_CHAR_LIMIT)),
      (request) => {
        prompt = contentText(request.messages[1]?.content ?? []);
        return titleCall("Generated title");
      },
    ]);
    try {
      await submit(opened, "Opening request");
      await idle(opened);
      expect(prompt).toContain("<user>Opening request</user>");
      expect(prompt.match(/x/g)?.length).toBe(
        SOURCE_CHAR_LIMIT - "Opening request".length,
      );
    } finally {
      await opened.harness.close(context);
    }
  });

  it("keeps the opening request and final answer beyond one entry page", async () => {
    let prompt = "";
    const toolRounds = Array.from({ length: 60 }, () =>
      titleCall("Intermediate title"),
    );
    const opened = await openHarness([
      ...toolRounds,
      fauxAssistantMessage("Final answer"),
      (request) => {
        prompt = contentText(request.messages[1]?.content ?? []);
        return titleCall("Generated title");
      },
    ]);
    try {
      await submit(opened, "Opening request");
      await idle(opened);
      expect(prompt).toBe(
        "<conversation>\n<user>Opening request</user>\n<assistant>Final answer</assistant>\n</conversation>",
      );
    } finally {
      await opened.harness.close(context);
    }
  });

  it("uses a task-owned naming conversation with a system prompt, one data message and only set_title", async () => {
    const requests: TranscriptContext[] = [];
    const modelIds: string[] = [];
    const opened = await openHarness([
      fauxAssistantMessage("Refresh the connection"),
      (request, _options, _state, model) => {
        requests.push(request);
        modelIds.push(model.id);
        return titleCall("  Connection reliability  ");
      },
      fauxAssistantMessage("Second answer"),
    ]);
    try {
      await submit(opened, "Fix <connection> & timeouts");
      await idle(opened);
      await expect(state(opened)).resolves.toEqual({
        title: "Connection reliability",
        activeTaskId: null,
      });
      expect(modelIds).toEqual(["source"]);
      const messages = requests[0]?.messages ?? [];
      expect(messages.map((message) => message.role)).toEqual([
        "system",
        "user",
      ]);
      const system = messages[0];
      expect(JSON.stringify(system)).toContain("Call set_title exactly once");
      expect(JSON.stringify(system)).toContain("set_title");
      const user = messages[1];
      expect(contentText(user?.content ?? [])).toBe(
        "<conversation>\n<user>Fix &lt;connection&gt; &amp; timeouts</user>\n<assistant>Refresh the connection</assistant>\n</conversation>",
      );
      const [task] = await tasks(opened);
      const [naming] = await namingConversations(opened);
      expect(task).toMatchObject({
        background: true,
        conversationId: opened.root.id,
        state: { status: "terminal", outcome: { status: "completed" } },
      });
      expect(naming?.owner?.taskId).toBe(task?.id);
      if (naming === undefined) throw new Error("Missing naming conversation");
      const child = await opened.harness.conversation(naming.id, context);
      const agent = await child?.agent(context);
      expect(agent?.tools.map((tool) => tool.name)).toEqual(["set_title"]);
      expect(agent?.maxTurns).toBe(1);
      expect(agent?.extensions.map((extension) => extension.name)).toEqual([
        "session-title",
      ]);
      const source = await opened.root.context(context);
      expect(JSON.stringify(source.messages)).not.toContain(
        "Connection reliability",
      );
    } finally {
      await opened.harness.close(context);
    }
  });

  it("uses custom instructions from the resolver", async () => {
    const opened = await openHarness(
      [
        fauxAssistantMessage("Source answer"),
        (request) => {
          const system = request.messages[0];
          expect(JSON.stringify(system)).toContain(
            "Name the failed connection",
          );
          return titleCall("Custom title");
        },
      ],
      {
        resolveConfiguration: () => ({
          instructions: "Name the failed connection. Call set_title once.",
        }),
      },
    );
    try {
      await submit(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toMatchObject({
        title: "Custom title",
      });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("admits nothing when the resolver returns blank instructions", async () => {
    const opened = await openHarness([], {
      resolveConfiguration: () => ({ instructions: "   " }),
    });
    try {
      await launch(opened);
      await idle(opened);

      await expect(state(opened)).resolves.toBeUndefined();
      await expect(tasks(opened)).resolves.toHaveLength(0);
      const launches = await opened.storage.scanTasks(
        { kind: "session-title.launch" },
        100,
        undefined,
        context,
      );
      expect(launches.items).toHaveLength(1);
      expect(launches.items[0]?.state).toMatchObject({
        status: "terminal",
        outcome: {
          status: "failed",
          error: { message: "The naming instructions must not be empty" },
        },
      });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("does not generate a title when the run ends by terminating", async () => {
    const opened = await openHarness(
      [
        fauxAssistantMessage(fauxToolCall("stop_run", {}), {
          stopReason: "toolUse",
        }),
      ],
      { tools: [stopTool] },
    );
    try {
      await submit(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toBeUndefined();
      await expect(tasks(opened)).resolves.toHaveLength(0);
    } finally {
      await opened.harness.close(context);
    }
  });

  it("leaves the title empty when the naming run is aborted", async () => {
    const held = gate();
    const opened = await openHarness([
      async (_request, options) => {
        await Promise.race([held.promise, waitForSignal(options?.signal)]);
        return titleCall("Interrupted title");
      },
    ]);
    try {
      await launch(opened);
      await expect.poll(() => opened.faux.state.callCount).toBe(1);
      await opened.root.abort(context, { background: true });
      await expect
        .poll(
          async () => {
            const current = await state(opened);
            return current?.activeTaskId ?? null;
          },
          { timeout: 10_000 },
        )
        .toBe(null);
      await expect(state(opened)).resolves.toEqual({
        title: null,
        activeTaskId: null,
      });
      const [task] = await tasks(opened);
      expect(task?.state).toMatchObject({
        status: "terminal",
        outcome: { status: "aborted" },
      });
    } finally {
      held.resolve();
      await opened.harness.close(context);
    }
  });

  it("completes without regenerating when the stored result survives", async () => {
    const opened = await openHarness([
      titleCall("Existing title"),
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Naming unavailable",
      }),
    ]);
    try {
      await launch(opened);
      await idle(opened);
      await expect(state(opened)).resolves.toMatchObject({
        title: "Existing title",
      });
      await launch(opened);
      await idle(opened);
      const [task] = await tasks(opened);
      expect(task?.state).toMatchObject({
        status: "terminal",
        outcome: { status: "completed" },
      });
      await expect(state(opened)).resolves.toEqual({
        title: "Existing title",
        activeTaskId: null,
      });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("does not regenerate a title for a follow-up answer", async () => {
    const opened = await openHarness([
      fauxAssistantMessage("Refresh the connection"),
      titleCall("Connection reliability"),
      fauxAssistantMessage("Second answer"),
    ]);
    try {
      await submit(opened, "Fix <connection> & timeouts");
      await idle(opened);
      await submit(opened, "Continue");
      await idle(opened);
      expect(opened.faux.state.callCount).toBe(3);
      await expect(tasks(opened)).resolves.toHaveLength(1);
    } finally {
      await opened.harness.close(context);
    }
  });

  it("uses the configured model without falling back", async () => {
    const seen: string[] = [];
    const opened = await openHarness(
      [
        fauxAssistantMessage("Source answer"),
        (_request, _options, _state, model) => {
          seen.push(model.id);
          return titleCall("Configured title");
        },
      ],
      { model: namingModel },
    );
    try {
      await submit(opened);
      await idle(opened);
      expect(seen).toEqual(["naming"]);
      await expect(state(opened)).resolves.toMatchObject({
        title: "Configured title",
      });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("resolves the model at each admission", async () => {
    const seen: string[] = [];
    let configured: { model?: typeof namingModel } = { model: namingModel };
    const opened = await openHarness(
      [
        (_request, _options, _state, model) => {
          seen.push(model.id);
          return titleCall("First title");
        },
        (_request, _options, _state, model) => {
          seen.push(model.id);
          return titleCall("Second title");
        },
      ],
      { resolveConfiguration: () => configured },
    );
    try {
      await launch(opened);
      await idle(opened);
      configured = {};
      await launch(opened);
      await idle(opened);

      expect(seen).toEqual(["naming", "source"]);
      await expect(state(opened)).resolves.toMatchObject({
        title: "Second title",
      });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("admits nothing when configuration resolution fails", async () => {
    const opened = await openHarness([], {
      resolveConfiguration: () => {
        throw new Error("Configuration unavailable");
      },
    });
    try {
      await launch(opened);
      await idle(opened);

      await expect(state(opened)).resolves.toBeUndefined();
      await expect(tasks(opened)).resolves.toHaveLength(0);
      const launches = await opened.storage.scanTasks(
        { kind: "session-title.launch" },
        100,
        undefined,
        context,
      );
      expect(launches.items).toHaveLength(1);
      expect(launches.items[0]?.state).toMatchObject({ status: "terminal" });
    } finally {
      await opened.harness.close(context);
    }
  });

  it("keeps the resolved model after restarting with different options", async () => {
    const storage = new RestartableMemoryStorage();
    const seen: string[] = [];
    let opened = await openHarness(
      [
        fauxAssistantMessage("Source answer"),
        async (_request, options, _state, model) => {
          seen.push(model.id);
          await waitForSignal(options?.signal);
          return titleCall("Interrupted title");
        },
      ],
      { storage, model: namingModel },
    );
    try {
      await submit(opened);
      await expect.poll(() => seen).toEqual(["naming"]);
      await opened.harness.close(context);
      opened = await openHarness([titleCall("Recovered title")], {
        storage,
      });
      opened.harness.resume();
      await idle(opened);

      await expect(state(opened)).resolves.toMatchObject({
        title: "Recovered title",
      });
      const [naming] = await namingConversations(opened);
      if (naming === undefined) throw new Error("Missing naming conversation");
      const child = await opened.harness.conversation(naming.id, context);
      const agent =
        child === undefined ? undefined : await child.agent(context);
      expect(agent?.model).toEqual(namingModel);
    } finally {
      await opened.harness.close(context);
    }
  });

  it.each([
    [
      "provider failure",
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Provider unavailable",
      }),
      "Title generation failed: model_error",
    ],
    [
      "plain text",
      fauxAssistantMessage("A plain title"),
      "Naming run ended without storing a title",
    ],
    [
      "invalid tool arguments",
      titleCall("   "),
      "Title generation failed: turn_limit",
    ],
    [
      "oversized title",
      titleCall("x".repeat(81)),
      "Title generation failed: turn_limit",
    ],
  ])(
    "records %s outside the source transcript and does not retry after another answer",
    async (_name, response, message) => {
      const opened = await openHarness([
        fauxAssistantMessage("First answer"),
        response,
        fauxAssistantMessage("Second answer"),
      ]);
      try {
        await submit(opened);
        await idle(opened);
        await expect(state(opened)).resolves.toEqual({
          title: null,
          activeTaskId: null,
        });
        const [task] = await tasks(opened);
        expect(task?.state).toMatchObject({
          status: "terminal",
          outcome: {
            status: "failed",
            error: { message },
          },
        });
        await expect(namingConversations(opened)).resolves.toHaveLength(1);
        const launches = await opened.storage.scanTasks(
          { kind: "session-title.launch" },
          100,
          undefined,
          context,
        );
        expect(launches.items).toHaveLength(1);
        const source = await opened.root.context(context);
        const transcript = JSON.stringify(source.messages);
        expect(transcript).not.toContain("Title generation failed");
        expect(transcript).not.toContain("Provider unavailable");
        await submit(opened, "Another question");
        await idle(opened);
        expect(opened.faux.state.callCount).toBe(3);
        await expect(tasks(opened)).resolves.toHaveLength(1);
      } finally {
        await opened.harness.close(context);
      }
    },
  );

  it("creates the document before a watch and exposes replacements to independent consumers", async () => {
    const held = gate();
    const opened = await openHarness([
      async () => {
        await held.promise;
        return titleCall("Initial title");
      },
      titleCall("Replacement title"),
    ]);
    try {
      await launch(opened);
      await expect.poll(() => opened.faux.state.callCount).toBe(1);
      const watch = await opened.harness.watchDoc(
        SessionTitleDoc,
        opened.root.id,
        context,
      );
      expect(watch?.value).toEqual({
        title: null,
        activeTaskId: expect.any(Number),
      });
      if (watch === undefined) throw new Error("Missing title watch");
      const titles: (string | null)[] = [];
      watch.start(async (call) => {
        if (call.kind === "value") titles.push(call.value.title);
      });
      held.resolve();
      await idle(opened);
      await launch(opened);
      await idle(opened);
      await expect.poll(() => titles).toContain("Replacement title");
      expect(titles).toContain("Initial title");
      const conversations = await opened.root.commit(async (tx) => {
        const page = await tx.scanConversations({}, 100);
        return page.items;
      }, context);
      const source = conversations.find(
        (conversation) => conversation.id === opened.root.id,
      );
      expect(source).toBeDefined();
      await expect(state(opened)).resolves.toMatchObject({
        title: "Replacement title",
      });
      await watch.stop();
    } finally {
      held.resolve();
      await opened.harness.close(context);
    }
  });

  it("recovers the same naming conversation and request after reopening memory storage", async () => {
    const storage = new RestartableMemoryStorage();
    let opened = await openHarness(
      [
        fauxAssistantMessage("Source answer"),
        async (_request, options) => {
          await waitForSignal(options?.signal);
          return titleCall("Interrupted title");
        },
      ],
      { storage },
    );
    try {
      await submit(opened);
      await expect.poll(() => opened.faux.state.callCount).toBe(2);
      const before = await namingConversations(opened);
      const submissions = await storage.scanSubmissions(
        { conversationId: before[0]?.id },
        100,
        undefined,
        context,
      );
      await opened.harness.close(context);
      opened = await openHarness([titleCall("Recovered title")], { storage });
      opened.harness.resume();
      await idle(opened);
      await expect(state(opened)).resolves.toMatchObject({
        title: "Recovered title",
      });
      await expect(namingConversations(opened)).resolves.toEqual(before);
      const after = await storage.scanSubmissions(
        { conversationId: before[0]?.id },
        100,
        undefined,
        context,
      );
      expect(after.items.map((submission) => submission.id)).toEqual(
        submissions.items.map((submission) => submission.id),
      );
      await opened.harness.close(context);
      opened = await openHarness([], { storage });
      const watch = await opened.harness.watchDoc(
        SessionTitleDoc,
        opened.root.id,
        context,
      );
      expect(watch?.value.title).toBe("Recovered title");
      await watch?.stop();
    } finally {
      await opened.harness.close(context);
    }
  });
});
