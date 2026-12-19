import {
  defineDoc,
  defineDocFamily,
  type EntryId,
} from "@earendil-works/pi-durable";
import { oneOf, type Static } from "@earendil-works/pi-schema";

export const RunOutcome = oneOf(["done", "needs_input", "failed", "partial"]);
export type RunOutcome = Static<typeof RunOutcome>;

export type GenerationState<T> =
  | { status: "pending" }
  | { status: "completed"; value: T }
  | { status: "failed" };

export type LatestRunReportState = {
  runEntryId: EntryId | null;
};

export type RunReportState = {
  summary: GenerationState<{
    text: string;
    generatedAt: string;
  }>;
  outcome: GenerationState<RunOutcome>;
};

export const LatestRunReportDoc = defineDoc<LatestRunReportState>({
  kind: "run-report.latest",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ runEntryId: null }),
  checkpointWhen: () => false,
});

export const RunReportDoc = defineDocFamily<RunReportState, EntryId>({
  kind: "run-report",
  version: 1,
  scope: "conversation",
  family: true,
  history: "latest",
  fork: "initial",
  initial: () => ({
    summary: { status: "pending" },
    outcome: { status: "pending" },
  }),
  checkpointWhen: () => false,
});
