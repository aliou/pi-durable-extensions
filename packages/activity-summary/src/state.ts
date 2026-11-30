import {
  defineDoc,
  type EntryId,
  type TaskId,
} from "@earendil-works/pi-durable";
import {
  compile,
  nullable,
  obj,
  oneOf,
  type Static,
  str,
  unsafe,
} from "@earendil-works/pi-schema";

export const RunOutcome = oneOf(["done", "needs_input", "failed", "partial"]);
export type ActivityRunOutcome = Static<typeof RunOutcome>;

export type ActivitySummaryState = {
  latest: {
    summary: string;
    runOutcome: ActivityRunOutcome | null;
    at: string;
    runEntryId: EntryId;
  } | null;
  activeTaskId: TaskId | null;
  activeRunEntryId: EntryId | null;
};

const isLegacyState = compile(
  obj({
    latest: nullable(
      obj({
        summary: str(),
        outcome: RunOutcome,
        at: str(),
        runEntryId: unsafe<EntryId>({ type: "integer", minimum: 0 }),
      }),
    ),
    activeTaskId: nullable(unsafe<TaskId>({ type: "integer", minimum: 0 })),
  }),
).check;

export const ActivitySummaryDoc = defineDoc<ActivitySummaryState>({
  kind: "activity-summary",
  version: 2,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    latest: null,
    activeTaskId: null,
    activeRunEntryId: null,
  }),
  migrate: (value) => {
    if (!isLegacyState(value)) throw new Error("Invalid activity summary");
    return {
      latest:
        value.latest === null
          ? null
          : {
              summary: value.latest.summary,
              runOutcome: value.latest.outcome,
              at: value.latest.at,
              runEntryId: value.latest.runEntryId,
            },
      activeTaskId: null,
      activeRunEntryId: null,
    };
  },
  checkpointWhen: () => false,
});
