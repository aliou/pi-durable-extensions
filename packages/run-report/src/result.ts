import { defineDoc } from "@earendil-works/pi-durable";
export const SummaryResultDoc = defineDoc<{
  stored: boolean;
  summary: string | null;
}>({
  kind: "run-report.summary.result",
  version: 1,
  scope: "task",
  initial: () => ({ stored: false, summary: null }),
  checkpointWhen: () => false,
});
