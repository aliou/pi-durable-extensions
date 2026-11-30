import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { assert, describe, expect, it } from "vitest";
import {
  launch,
  state,
  summarizationConversations,
  tasks,
} from "../tests/activity";
import { waitForSignal } from "../tests/gates";
import {
  harnessSuite,
  idle,
  RestartableMemoryStorage,
  submit,
} from "../tests/harness";
import "../tests/matchers";
import { classification, summaryCall, summaryModel } from "../tests/models";

const harness = harnessSuite();

describe("createActivitySummaryExtension", () => {
  it("stores one summary and classified outcome per answered run", async () => {
    const outcomes = ["done", "needs_input"] as const;
    let classificationIndex = 0;
    const opened = await harness.open(
      [
        fauxAssistantMessage("Connection handling is fixed"),
        summaryCall("Fixed connection timeouts"),
        fauxAssistantMessage("Which timeout should I use?"),
        summaryCall("Asked which timeout to use"),
      ],
      {
        classify: () =>
          classification(outcomes[classificationIndex++] ?? "done"),
      },
    );

    await submit(opened);
    await idle(opened);
    const first = await state(opened);
    assert(first?.latest, "first activity should be stored");
    expect(first.latest).toMatchObject({
      summary: "Fixed connection timeouts",
      runOutcome: "done",
    });
    await submit(opened, "Configure the client");
    await idle(opened);
    const second = await state(opened);
    assert(second?.latest, "second activity should be stored");

    expect(second.latest).toMatchObject({
      summary: "Asked which timeout to use",
      runOutcome: "needs_input",
    });
    expect(second.latest.runEntryId).not.toBe(first.latest.runEntryId);
    expect(opened.faux.state.callCount).toBe(4);
    await expect(tasks(opened, "activity-summary.run")).resolves.toHaveLength(
      2,
    );
  });

  it("runs the summary worker in a dedicated child conversation", async () => {
    const opened = await harness.open([
      fauxAssistantMessage("Source answer"),
      summaryCall("Summarized the run"),
    ]);

    await submit(opened);
    await idle(opened);

    const children = await summarizationConversations(opened);
    expect(children).toHaveLength(1);
    const [child] = children;
    assert(child, "summarization conversation should exist");
    const conversation = await opened.harness.conversation(child.id, context);
    assert(conversation, "summarization handle should exist");
    const agent = await conversation.agent(context);
    expect(agent.tools.map((tool) => tool.name)).toEqual(["set_summary"]);
    expect(agent.maxTurns).toBe(1);
    const sourceAgent = await opened.root.agent(context);
    expect(sourceAgent.tools).toEqual([]);
  });

  it("uses the configured summarization model", async () => {
    const models: string[] = [];
    const opened = await harness.open(
      [
        fauxAssistantMessage("Source answer"),
        (_request, _options, _state, model) => {
          models.push(model.id);
          return summaryCall("Summarized the run");
        },
      ],
      { model: summaryModel },
    );

    await submit(opened);
    await idle(opened);

    expect(models).toEqual(["summary"]);
  });

  it("uses the summary model for the outcome when no classifier is configured", async () => {
    const models: string[] = [];
    const opened = await harness.open(
      [
        fauxAssistantMessage("Source answer"),
        (request, _options, _state, model) => {
          models.push(model.id);
          return JSON.stringify(request.messages[0]).includes(
            "Classify the outcome",
          )
            ? fauxAssistantMessage("done")
            : summaryCall("Summarized the run");
        },
        (request, _options, _state, model) => {
          models.push(model.id);
          return JSON.stringify(request.messages[0]).includes(
            "Classify the outcome",
          )
            ? fauxAssistantMessage("done")
            : summaryCall("Summarized the run");
        },
      ],
      { classifier: null },
    );

    await submit(opened);
    await idle(opened);

    expect(models).toEqual(["summary", "summary"]);
    expect(opened.classifications).toEqual([]);
    const [outcome] = await tasks(opened, "activity-summary.classify");
    expect(outcome?.state).toMatchObject({
      status: "terminal",
      outcome: { status: "completed", result: "done" },
    });
    await expect(opened).toHaveActivity({
      summary: "Summarized the run",
      runOutcome: "done",
      at: expect.any(String),
      runEntryId: expect.any(Number),
    });
  });

  it("fully replaces the summarization instructions", async () => {
    let system = "";
    const opened = await harness.open(
      [
        fauxAssistantMessage("Source answer"),
        (request) => {
          system = JSON.stringify(request.messages[0]);
          return summaryCall("Custom summary");
        },
      ],
      { instructions: "Use the custom output contract." },
    );

    await submit(opened);
    await idle(opened);

    expect(system).toContain("Use the custom output contract.");
    expect(system).not.toContain("Call set_summary exactly once");
  });

  it("does not schedule workers for an unanswered source run", async () => {
    const opened = await harness.open([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Source unavailable",
      }),
    ]);

    await submit(opened);
    await idle(opened);
    const current = await state(opened);

    expect(current).toBeUndefined();
    await expect(tasks(opened, "activity-summary.launch")).resolves.toEqual([]);
    await expect(tasks(opened, "activity-summary.run")).resolves.toEqual([]);
    expect(opened.classifications).toHaveLength(0);
  });
});

describe("when a worker fails", () => {
  it.each([
    [
      "provider failure",
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "Provider unavailable",
      }),
      "Summary generation failed: model_error",
    ],
    [
      "plain text",
      fauxAssistantMessage("A plain summary"),
      "Summarization run ended without storing a summary",
    ],
    [
      "invalid arguments",
      summaryCall("x".repeat(201)),
      "Summary generation failed: turn_limit",
    ],
  ])(
    "preserves the previous activity after %s",
    async (_name, response, message) => {
      const opened = await harness.open([
        summaryCall("Existing summary"),
        response,
      ]);

      await launch(opened);
      await idle(opened);
      const existing = await state(opened);
      await launch(opened);
      await idle(opened);
      const current = await state(opened);

      expect(current).toEqual({
        latest: existing?.latest,
        activeTaskId: null,
        activeRunEntryId: null,
      });
      const generated = await tasks(opened, "activity-summary.write");
      expect(generated.at(-1)?.state).toMatchObject({
        status: "terminal",
        outcome: {
          status: "failed",
          error: { message },
        },
      });
    },
  );

  it("keeps a successful summary when classification fails", async () => {
    const opened = await harness.open(
      [summaryCall("Summary without an outcome")],
      {
        classify: () => ({
          ...classification("done"),
          stopReason: "error",
          errorMessage: "Classifier unavailable",
        }),
      },
    );

    await launch(opened);
    await idle(opened);
    const current = await state(opened);

    expect(current?.latest).toMatchObject({
      summary: "Summary without an outcome",
      runOutcome: null,
    });
    expect(current?.activeTaskId).toBeNull();
    expect(current?.activeRunEntryId).toBeNull();
    const [task] = await tasks(opened, "activity-summary.classify");
    assert(task, "classifier task should exist");
    expect(task.state).toMatchObject({
      status: "terminal",
      outcome: {
        status: "failed",
        error: { detail: "Classifier unavailable" },
      },
    });
  });
});

describe("when the Harness restarts", () => {
  it("reuses the summarization conversation and request", async () => {
    const storage = new RestartableMemoryStorage();
    let opened = await harness.open(
      [
        fauxAssistantMessage("Source answer"),
        async (_request, options) => {
          await waitForSignal(options?.signal);
          return summaryCall("Interrupted summary");
        },
      ],
      { storage },
    );

    await submit(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(2);
    const before = await summarizationConversations(opened);
    expect(before).toHaveLength(1);
    const [child] = before;
    assert(child, "summarization conversation should exist");
    const submissions = await storage.scanSubmissions(
      { conversationId: child.id },
      100,
      undefined,
      context,
    );
    await harness.close();
    opened = await harness.open([summaryCall("Recovered summary")], {
      storage,
    });
    opened.harness.resume();
    await idle(opened);
    const recovered = await state(opened);

    expect(recovered?.latest).toMatchObject({
      summary: "Recovered summary",
      runOutcome: "done",
    });
    const conversations = await summarizationConversations(opened);
    expect(conversations).toEqual(before);
    const after = await storage.scanSubmissions(
      { conversationId: child.id },
      100,
      undefined,
      context,
    );
    expect(after.items.map((submission) => submission.id)).toEqual(
      submissions.items.map((submission) => submission.id),
    );
    const [classified] = await tasks(opened, "activity-summary.classify");
    assert(classified, "classifier task should exist");
    expect(classified.state).toMatchObject({
      status: "terminal",
      outcome: {
        status: "completed",
        result: "done",
      },
    });
  });
});
