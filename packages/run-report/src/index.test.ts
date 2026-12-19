import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { assert, describe, expect, it } from "vitest";
import { snapshotLatestRunReport } from "../src/index";
import { waitForSignal } from "../tests/gates";
import {
  harnessSuite,
  idle,
  RestartableMemoryStorage,
  submit,
} from "../tests/harness";
import {
  latestPointer,
  launch,
  report,
  summarizationConversations,
  tasks,
} from "../tests/report";
import "../tests/matchers";
import {
  classification,
  classifierModel,
  summaryCall,
  summaryModel,
} from "../tests/models";

const harness = harnessSuite();

describe("createRunReportExtension", () => {
  it("stores one report per answered run", async () => {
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
    const firstPointer = await latestPointer(opened);
    const firstEntryId = firstPointer?.runEntryId;
    assert(firstEntryId !== undefined && firstEntryId !== null);
    const first = await report(opened, firstEntryId);
    assert(first?.summary.status === "completed");
    expect(first.summary.value.text).toBe("Fixed connection timeouts");
    expect(first.outcome).toEqual({ status: "completed", value: "done" });

    await submit(opened, "Configure the client");
    await idle(opened);
    const secondPointer = await latestPointer(opened);
    const secondEntryId = secondPointer?.runEntryId;
    assert(secondEntryId !== undefined && secondEntryId !== null);
    expect(secondEntryId).not.toBe(firstEntryId);
    const second = await report(opened, secondEntryId);
    assert(second?.summary.status === "completed");
    expect(second.summary.value.text).toBe("Asked which timeout to use");
    expect(second.outcome).toEqual({
      status: "completed",
      value: "needs_input",
    });
    const firstAgain = await report(opened, firstEntryId);
    expect(firstAgain).toEqual(first);
    expect(opened.faux.state.callCount).toBe(4);
    await expect(tasks(opened, "run-report.generate")).resolves.toHaveLength(2);
  });

  it("exposes the latest report without task inspection", async () => {
    const opened = await harness.open([summaryCall("Summarized the run")]);

    const before = await snapshotLatestRunReport(
      opened.harness,
      opened.root.id,
      context,
    );
    expect(before).toBeUndefined();

    const runEntryId = await launch(opened);
    await idle(opened);

    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(runEntryId);
    const latest = await snapshotLatestRunReport(
      opened.harness,
      opened.root.id,
      context,
    );
    assert(latest?.summary.status === "completed");
    expect(latest.summary.value.text).toBe("Summarized the run");
    expect(latest.outcome).toEqual({ status: "completed", value: "done" });
  });

  it("runs the summary worker in a dedicated child conversation", async () => {
    const opened = await harness.open([summaryCall("Summarized the run")]);

    await launch(opened);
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

  it("resolves the model and instructions at each launch", async () => {
    const models: string[] = [];
    let configured = { model: summaryModel, classifier: classifierModel };
    const opened = await harness.open(
      [
        (_request, _options, _state, model) => {
          models.push(model.id);
          return summaryCall("First summary");
        },
        (_request, _options, _state, model) => {
          models.push(model.id);
          return summaryCall("Second summary");
        },
      ],
      { resolveConfiguration: () => configured },
    );

    const firstEntryId = await launch(opened);
    await idle(opened);
    configured = {
      model: { provider: "faux", modelId: "source" },
      classifier: classifierModel,
    };
    const secondEntryId = await launch(opened);
    await idle(opened);

    expect(models).toEqual(["summary", "source"]);
    const first = await report(opened, firstEntryId);
    const second = await report(opened, secondEntryId);
    expect(first?.summary.status).toBe("completed");
    expect(second?.summary.status).toBe("completed");
  });

  it("creates no report when configuration resolution fails", async () => {
    const opened = await harness.open([summaryCall("Unused summary")], {
      resolveConfiguration: () => {
        throw new Error("Configuration unavailable");
      },
    });

    const runEntryId = await launch(opened);
    await idle(opened);

    const pointer = await latestPointer(opened);
    expect(pointer).toBeUndefined();
    const stored = await report(opened, runEntryId);
    expect(stored).toBeUndefined();
    const [launchTask] = await tasks(opened, "run-report.launch");
    expect(launchTask?.state).toMatchObject({ status: "terminal" });
  });

  it("uses the configured summarization model", async () => {
    const models: string[] = [];
    const opened = await harness.open(
      [
        (_request, _options, _state, model) => {
          models.push(model.id);
          return summaryCall("Summarized the run");
        },
      ],
      { model: summaryModel },
    );

    await launch(opened);
    await idle(opened);

    expect(models).toEqual(["summary"]);
  });

  it("uses the summary model for the outcome when no classifier is configured", async () => {
    const models: string[] = [];
    const opened = await harness.open(
      [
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

    const runEntryId = await launch(opened);
    await idle(opened);

    expect(models).toEqual(["summary"]);
    expect(opened.classifications).toEqual([]);
    const [classify] = await tasks(opened, "run-report.classify");
    expect(classify?.state).toMatchObject({
      status: "terminal",
      outcome: { status: "completed", result: "done" },
    });
    const current = await report(opened, runEntryId);
    expect(current?.outcome).toEqual({ status: "completed", value: "done" });
  });

  it("fully replaces the summarization instructions", async () => {
    let system = "";
    const opened = await harness.open(
      [
        (request) => {
          system = JSON.stringify(request.messages[0]);
          return summaryCall("Custom summary");
        },
      ],
      { instructions: "Use the custom output contract." },
    );

    await launch(opened);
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

    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId ?? null).toBeNull();
    await expect(tasks(opened, "run-report.launch")).resolves.toEqual([]);
    await expect(tasks(opened, "run-report.generate")).resolves.toEqual([]);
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
  ])("marks the summary failed after %s", async (_name, response, message) => {
    const opened = await harness.open([response]);

    const runEntryId = await launch(opened);
    await idle(opened);
    const current = await report(opened, runEntryId);

    expect(current?.summary).toEqual({ status: "failed" });
    expect(current?.outcome).toEqual({ status: "completed", value: "done" });
    const generated = await tasks(opened, "run-report.summarize");
    expect(generated.at(-1)?.state).toMatchObject({
      status: "terminal",
      outcome: {
        status: "failed",
        error: { message },
      },
    });
  });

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

    const runEntryId = await launch(opened);
    await idle(opened);
    const current = await report(opened, runEntryId);

    assert(current?.summary.status === "completed");
    expect(current.summary.value.text).toBe("Summary without an outcome");
    expect(current.outcome).toEqual({ status: "failed" });
    const [classify] = await tasks(opened, "run-report.classify");
    assert(classify, "classifier task should exist");
    expect(classify.state).toMatchObject({
      status: "terminal",
      outcome: {
        status: "failed",
        error: { detail: "Classifier unavailable" },
      },
    });
  });
});

describe("when the Harness restarts", () => {
  it("keeps the resolved model after restarting with different options", async () => {
    const storage = new RestartableMemoryStorage();
    const seenModels: string[] = [];
    let opened = await harness.open(
      [
        (_request, _options, _state, model) => {
          seenModels.push(model.id);
          return summaryCall("Interrupted summary");
        },
      ],
      { storage },
    );

    const runEntryId = await launch(opened);
    await expect.poll(() => seenModels).toEqual(["summary"]);
    await harness.close();
    opened = await harness.open([summaryCall("Recovered summary")], {
      storage,
      resolveConfiguration: () => ({
        model: { provider: "faux", modelId: "source" },
      }),
    });
    opened.harness.resume();
    await idle(opened);

    const recovered = await report(opened, runEntryId);
    expect(recovered?.summary.status).toBe("completed");
    expect(seenModels).toEqual(["summary"]);
  });

  it("reuses the summarization conversation and request", async () => {
    const storage = new RestartableMemoryStorage();
    let opened = await harness.open(
      [
        async (_request, options) => {
          await waitForSignal(options?.signal);
          return summaryCall("Interrupted summary");
        },
      ],
      { storage },
    );

    const runEntryId = await launch(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(1);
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
    const recovered = await report(opened, runEntryId);

    assert(recovered?.summary.status === "completed");
    expect(recovered.summary.value.text).toBe("Recovered summary");
    expect(recovered.outcome).toEqual({ status: "completed", value: "done" });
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
  });
});
