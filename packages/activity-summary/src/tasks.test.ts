import { assert, describe, expect, it } from "vitest";
import {
  launch,
  startLaunch,
  state,
  tasks,
  writeEntry,
} from "../tests/activity";
import { gate, waitForGate } from "../tests/gates";
import { harnessSuite, idle } from "../tests/harness";
import "../tests/matchers";
import { classification, summaryCall } from "../tests/models";

const harness = harnessSuite();

describe("when summary generation and classification run", () => {
  it("starts both workers before either finishes", async () => {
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
    const initial = await state(opened);
    assert(initial, "activity document should exist");
    expect(initial.latest).toBeNull();
    classifier.resolve();
    await expect
      .poll(async () => {
        const [task] = await tasks(opened, "activity-summary.classify");
        return task?.state.status;
      })
      .toBe("terminal");
    const pending = await state(opened);
    assert(pending, "activity document should exist");
    expect(pending.latest).toBeNull();
    summary.resolve();
    await idle(opened);

    await expect(opened).toHaveActivity({
      summary: "Parallel summary",
      runOutcome: "partial",
      at: expect.any(String),
      runEntryId,
    });
  });

  it("publishes prose while the classifier is pending", async () => {
    const classifier = gate();
    const opened = await harness.open([summaryCall("Early summary")], {
      classify: async (_input, signal) => {
        await waitForGate(classifier, signal);
        return classification("done");
      },
    });

    const runEntryId = await launch(opened);
    await expect(opened).toHaveActivity({
      summary: "Early summary",
      runOutcome: null,
      at: expect.any(String),
      runEntryId,
    });
    const pending = await state(opened);
    assert(pending?.activeTaskId, "coordinator should remain active");
    classifier.resolve();
    await idle(opened);

    await expect(opened).toHaveActivity({
      summary: "Early summary",
      runOutcome: "done",
      at: expect.any(String),
      runEntryId,
    });
  });
});

describe("when runs overlap", () => {
  it("keeps the newer summary", async () => {
    const older = gate();
    const opened = await harness.open([
      async (_request, options) => {
        await waitForGate(older, options?.signal);
        return summaryCall("Stale summary");
      },
      summaryCall("Replacement summary"),
    ]);

    await launch(opened);
    await expect.poll(() => opened.faux.state.callCount).toBe(1);
    const newerRunEntryId = await launch(opened);
    await expect(opened).toHaveActivity({
      summary: "Replacement summary",
      runOutcome: "done",
      at: expect.any(String),
      runEntryId: newerRunEntryId,
    });
    older.resolve();
    await idle(opened);
    const current = await state(opened);

    expect(current?.latest?.summary).toBe("Replacement summary");
    expect(current?.activeTaskId).toBeNull();
  });

  it("rejects an older launcher while classification is pending", async () => {
    const classifier = gate();
    const opened = await harness.open([summaryCall("Current summary")], {
      classify: async (_input, signal) => {
        await waitForGate(classifier, signal);
        return classification("done");
      },
    });

    const olderRunEntryId = await writeEntry(opened, "Older request");
    const newerRunEntryId = await launch(opened);
    await expect(opened).toHaveActivity({
      summary: "Current summary",
      runOutcome: null,
      at: expect.any(String),
      runEntryId: newerRunEntryId,
    });
    const active = await state(opened);
    assert(active?.activeTaskId, "newer coordinator should be active");
    await startLaunch(
      opened,
      "<run><user>Older request</user></run>",
      olderRunEntryId,
    );
    await expect
      .poll(async () => {
        const launched = await tasks(opened, "activity-summary.launch");
        return launched.map((task) => task.state.status);
      })
      .toEqual(["terminal", "terminal"]);

    await expect(tasks(opened, "activity-summary.run")).resolves.toHaveLength(
      1,
    );
    const afterOlderLaunch = await state(opened);
    assert(afterOlderLaunch, "activity document should exist");
    expect(afterOlderLaunch.activeTaskId).toBe(active.activeTaskId);
    classifier.resolve();
    await idle(opened);
    await expect(opened).toHaveActivity({
      summary: "Current summary",
      runOutcome: "done",
      at: expect.any(String),
      runEntryId: newerRunEntryId,
    });
  });
});
