import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { EntryId } from "@earendil-works/pi-durable";
import { expect } from "vitest";
import { type RunOutcome, snapshotLatestRunReport } from "../src/index";
import type { Opened } from "./harness";
import { latestPointer } from "./report";

export type ExpectedReport = {
  summary: string | "pending" | "failed";
  outcome: RunOutcome | "pending" | "failed";
  runEntryId?: EntryId;
};

declare module "vitest" {
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toHaveReport(expected: ExpectedReport): R;
  }
}

async function actualReport(opened: Opened) {
  const pointer = await latestPointer(opened);
  const report = await snapshotLatestRunReport(
    opened.harness,
    opened.root.id,
    context,
  );
  return {
    runEntryId: pointer?.runEntryId ?? undefined,
    summary: report
      ? report.summary.status === "completed"
        ? report.summary.value.text
        : report.summary.status
      : undefined,
    outcome: report
      ? report.outcome.status === "completed"
        ? report.outcome.value
        : report.outcome.status
      : undefined,
  };
}

expect.extend({
  async toHaveReport(received: Opened, expected: ExpectedReport) {
    let actual: Awaited<ReturnType<typeof actualReport>> | undefined;
    let matches = false;
    await expect
      .poll(async () => {
        actual = await actualReport(received);
        const subset: Record<string, unknown> = {
          summary: expected.summary,
          outcome: expected.outcome,
        };
        if (expected.runEntryId !== undefined) {
          subset.runEntryId = expected.runEntryId;
        }
        matches =
          actual.summary === subset.summary &&
          actual.outcome === subset.outcome &&
          (expected.runEntryId === undefined ||
            actual.runEntryId === expected.runEntryId);
        return matches;
      })
      .toBe(true);
    return {
      pass: matches,
      message: () =>
        `expected report ${this.utils.printReceived(actual)} to match ${this.utils.printExpected(expected)}`,
    };
  },
});
