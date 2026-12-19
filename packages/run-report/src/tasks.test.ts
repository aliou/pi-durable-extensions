import {
  openFauxHarness,
  RestartableMemoryStorage,
} from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineExtension } from "@earendil-works/pi-durable";
import { assert, describe, expect, it } from "vitest";
import { RUN_REPORT_EXTENSION_NAME } from "../src/names";
import { createRunReportTasks } from "../src/tasks";
import { SetSummaryTool } from "../src/tool";
import { gate, waitForGate } from "../tests/gates";
import { harnessSuite, idle } from "../tests/harness";
import {
  classification,
  classifierModel,
  summaryCall,
  summaryModel,
} from "../tests/models";
import {
  latestPointer,
  launch,
  report,
  startLaunch,
  tasks,
  writeEntry,
} from "../tests/report";
import "../tests/matchers";

const harness = harnessSuite();

describe("when a run launches", () => {
  it("creates a pending report and advances the pointer", async () => {
    const summary = gate();
    const classifier = gate();
    const opened = await harness.open(
      [
        async (_request, options) => {
          await waitForGate(summary, options?.signal);
          return summaryCall("Parallel summary");
        },
      ],
      {
        classify: async (_input, signal) => {
          await waitForGate(classifier, signal);
          return classification("partial");
        },
      },
    );

    const runEntryId = await launch(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(1);
    await expect.poll(() => opened.classifications).toHaveLength(1);

    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(runEntryId);
    const pending = await report(opened, runEntryId);
    expect(pending).toEqual({
      summary: { status: "pending" },
      outcome: { status: "pending" },
    });

    summary.resolve();
    await expect(opened).toHaveReport({
      summary: "Parallel summary",
      outcome: "pending",
      runEntryId,
    });
    classifier.resolve();
    await idle(opened);

    await expect(opened).toHaveReport({
      summary: "Parallel summary",
      outcome: "partial",
      runEntryId,
    });
  });
});

describe("when runs overlap", () => {
  it("retains both reports and keeps latest on the newer run", async () => {
    const older = gate();
    const opened = await harness.open(
      [
        async (_request, options) => {
          await waitForGate(older, options?.signal);
          return summaryCall("Stale summary");
        },
        summaryCall("Replacement summary"),
      ],
      {
        classify: () => classification("needs_input"),
      },
    );

    const olderRunEntryId = await launch(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(1);
    const newerRunEntryId = await launch(opened);

    await expect(opened).toHaveReport({
      summary: "Replacement summary",
      outcome: "needs_input",
      runEntryId: newerRunEntryId,
    });
    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(newerRunEntryId);
    const stale = await report(opened, olderRunEntryId);
    expect(stale?.summary).toEqual({ status: "pending" });
    expect(stale?.outcome).toEqual({
      status: "completed",
      value: "needs_input",
    });

    older.resolve();
    await idle(opened);

    const finishedOlder = await report(opened, olderRunEntryId);
    assert(finishedOlder?.summary.status === "completed");
    expect(finishedOlder.summary.value.text).toBe("Stale summary");
    expect(finishedOlder.outcome).toEqual({
      status: "completed",
      value: "needs_input",
    });
    const finalPointer = await latestPointer(opened);
    expect(finalPointer?.runEntryId).toBe(newerRunEntryId);
    const finishedNewer = await report(opened, newerRunEntryId);
    assert(finishedNewer?.summary.status === "completed");
    expect(finishedNewer.summary.value.text).toBe("Replacement summary");
  });

  it("keeps a first-time older launch historical without moving latest backward", async () => {
    const opened = await harness.open([
      summaryCall("Replacement summary"),
      summaryCall("Historical summary"),
    ]);

    const olderRunEntryId = await writeEntry(opened, "Older request");
    const newerRunEntryId = await launch(opened);
    await idle(opened);
    await startLaunch(
      opened,
      "<run><user>Older request</user></run>",
      olderRunEntryId,
    );
    await idle(opened);

    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(newerRunEntryId);
    const historical = await report(opened, olderRunEntryId);
    assert(historical?.summary.status === "completed");
    expect(historical.summary.value.text).toBe("Historical summary");
    expect(historical.outcome).toEqual({ status: "completed", value: "done" });
    const latest = await report(opened, newerRunEntryId);
    assert(latest?.summary.status === "completed");
    expect(latest.summary.value.text).toBe("Replacement summary");
  });

  it("ignores a duplicate launch for the same run", async () => {
    const opened = await harness.open([summaryCall("Only summary")]);

    const runEntryId = await launch(opened);
    await idle(opened);
    const before = await report(opened, runEntryId);
    const parentsBefore = await tasks(opened, "run-report.generate");

    await startLaunch(
      opened,
      "<run><user>Recent request</user></run>",
      runEntryId,
    );
    await idle(opened);

    const after = await report(opened, runEntryId);
    expect(after).toEqual(before);
    const parentsAfter = await tasks(opened, "run-report.generate");
    expect(parentsAfter).toHaveLength(parentsBefore.length);
    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(runEntryId);
  });
});

describe("when a worker is aborted", () => {
  it("leaves no pending state", async () => {
    const summary = gate();
    const classifier = gate();
    const opened = await harness.open(
      [
        async (_request, options) => {
          await waitForGate(summary, options?.signal);
          return summaryCall("Never stored");
        },
      ],
      {
        classify: async (_input, signal) => {
          await waitForGate(classifier, signal);
          return classification("done");
        },
      },
    );

    const runEntryId = await launch(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(1);
    await expect.poll(() => opened.classifications).toHaveLength(1);

    await opened.root.abort(context, { background: true });
    await idle(opened);

    const current = await report(opened, runEntryId);
    expect(current?.summary).toEqual({ status: "failed" });
    expect(current?.outcome).toEqual({ status: "failed" });
    const pointer = await latestPointer(opened);
    expect(pointer?.runEntryId).toBe(runEntryId);
  });
});

type FakeReport = {
  summary: unknown;
  outcome: unknown;
};

describe("when the parent settles workers", () => {
  function fakeRuntime(report: FakeReport, outcomes: unknown[]) {
    return {
      conversationId: 1,
      outcomes: async () => outcomes,
      commit: async (change: (tx: unknown) => unknown) =>
        change({ doc: async () => report }),
    } as never;
  }

  const task = {
    input: {
      prompt: "",
      runEntryId: 1,
      model: summaryModel,
      classifier: classifierModel,
      instructions: null,
    },
    state: {
      phase: "collect",
      checkpoint: { phase: "collect", summarizeTaskId: 2, classifyTaskId: 3 },
    },
  } as never;

  it("maps fabricated faulted and orphaned outcomes to failed pending fields", async () => {
    const report: FakeReport = {
      summary: {
        status: "completed",
        value: { text: "Published", generatedAt: "2026-01-01T00:00:00.000Z" },
      },
      outcome: { status: "pending" },
    };

    const { GenerateRunReportTask } = createRunReportTasks(() => ({
      model: summaryModel,
      classifier: classifierModel,
    }));
    await GenerateRunReportTask.definition.phases.collect(
      task,
      fakeRuntime(report, [
        { status: "faulted", error: { message: "Uncaught throw" } },
        { status: "orphaned", reason: "missing_task" },
      ]),
      context,
    );

    expect(report.summary).toEqual({
      status: "completed",
      value: { text: "Published", generatedAt: "2026-01-01T00:00:00.000Z" },
    });
    expect(report.outcome).toEqual({ status: "failed" });
  });

  it("maps a faulted summary worker to a failed pending summary only", async () => {
    const report: FakeReport = {
      summary: { status: "pending" },
      outcome: { status: "completed", value: "partial" },
    };

    const { GenerateRunReportTask } = createRunReportTasks(() => ({
      model: summaryModel,
      classifier: classifierModel,
    }));
    await GenerateRunReportTask.definition.phases.collect(
      task,
      fakeRuntime(report, [
        { status: "faulted", error: { message: "Uncaught throw" } },
        { status: "completed", result: "partial" },
      ]),
      context,
    );

    expect(report.summary).toEqual({ status: "failed" });
    expect(report.outcome).toEqual({ status: "completed", value: "partial" });
  });
});

describe("when the Harness restarts without a worker definition", () => {
  it("marks the summary failed when the worker is orphaned", async () => {
    const summaryModelRef = { provider: "faux", modelId: "summary" } as const;
    const classifierModelRef = {
      provider: "faux",
      modelId: "outcome",
    } as const;

    const storage = new RestartableMemoryStorage();
    const first = await harness.open(
      [
        async (_request, options) => {
          await waitForSignalForever(options?.signal);
          return summaryCall("Interrupted");
        },
      ],
      { storage },
    );
    const runEntryId = await launch(first);
    await expect.poll(() => first.classifications).toHaveLength(1);
    await harness.close();

    const reopened = await openFauxHarness({
      responses: [summaryCall("Never used")],
      modelIds: ["source", "summary"],
      storage,
      configure: (registry) => {
        const tasks = createRunReportTasks(() => ({
          model: summaryModelRef,
          classifier: classifierModelRef,
        }));
        registry.install(
          defineExtension({
            name: RUN_REPORT_EXTENSION_NAME,
            tools: [SetSummaryTool],
            tasks: [
              tasks.LaunchRunReportTask,
              tasks.GenerateRunReportTask,
              tasks.ClassifyRunOutcomeTask,
            ],
          }),
        );
      },
    });
    const session = reopened as typeof first;
    session.harness.resume();
    const summarize = await tasks(session, "run-report.summarize");
    const [worker] = summarize;
    assert(worker, "summarize task should exist");
    await reopened.harness.abortTask(worker.id, context);
    await idle(session);

    const current = await report(session, runEntryId);
    expect(current?.summary).toEqual({ status: "failed" });
    expect(current?.outcome).toEqual({ status: "completed", value: "done" });
    const [generate] = await tasks(session, "run-report.generate");
    assert(generate, "parent task should exist");
    expect(generate.state).toMatchObject({
      status: "terminal",
      outcome: { status: "completed" },
    });
    await session.harness.close(context);
  });
});

async function waitForSignalForever(signal: AbortSignal | undefined) {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    signal?.addEventListener("abort", () => resolve(), { once: true });
  });
}
