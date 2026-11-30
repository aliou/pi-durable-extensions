import { defineDoc } from "@earendil-works/pi-durable";
import { bool, compile, obj } from "@earendil-works/pi-schema";

const isLegacyResult = compile(obj({ stored: bool() })).check;

export const SummaryResultDoc = defineDoc<{
  stored: boolean;
  summary: string | null;
}>({
  kind: "activity-summary.result",
  version: 2,
  scope: "task",
  initial: () => ({ stored: false, summary: null }),
  migrate: (value) => {
    if (!isLegacyResult(value)) throw new Error("Invalid summary result");
    return { stored: value.stored, summary: null };
  },
  checkpointWhen: () => false,
});
