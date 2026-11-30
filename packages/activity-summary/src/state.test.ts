import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { defineDoc } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { state } from "../tests/activity";
import { harnessSuite } from "../tests/harness";

const harness = harnessSuite();

describe("ActivitySummaryDoc migration through storage", () => {
  it("migrates a stored v1 document on open", async () => {
    const stored = defineDoc({
      kind: "activity-summary",
      version: 1,
      scope: "conversation",
      history: "latest",
      fork: "initial",
      initial: () => ({
        latest: {
          summary: "Stored summary",
          outcome: "partial",
          at: "2026-01-01T00:00:00.000Z",
          runEntryId: 1,
        },
        activeTaskId: 42,
      }),
      checkpointWhen: () => false,
    });
    const opened = await harness.open([]);

    await opened.root.commit(async (tx) => {
      await tx.doc(stored, opened.root.id);
    }, context);
    const current = await state(opened);

    expect(current).toEqual({
      latest: {
        summary: "Stored summary",
        runOutcome: "partial",
        at: "2026-01-01T00:00:00.000Z",
        runEntryId: 1,
      },
      activeTaskId: null,
      activeRunEntryId: null,
    });
  });

  it("maps a legacy null latest to null", async () => {
    const stored = defineDoc({
      kind: "activity-summary",
      version: 1,
      scope: "conversation",
      history: "latest",
      fork: "initial",
      initial: () => ({ latest: null, activeTaskId: 42 }),
      checkpointWhen: () => false,
    });
    const opened = await harness.open([]);

    await opened.root.commit(async (tx) => {
      await tx.doc(stored, opened.root.id);
    }, context);
    const current = await state(opened);

    expect(current).toEqual({
      latest: null,
      activeTaskId: null,
      activeRunEntryId: null,
    });
  });
});
