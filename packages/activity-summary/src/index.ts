import {
  defineExtension,
  GenerationTask,
  hook,
  hookTask,
  type ModelRef,
} from "@earendil-works/pi-durable";
import {
  ACTIVITY_SUMMARY_EXTENSION_NAME,
  ACTIVITY_SUMMARY_REQUEST_KIND,
} from "./names";
import { buildActivitySummaryPrompt } from "./prompt";
import { createActivitySummaryTasks } from "./tasks";
import { SetSummaryTool } from "./tool";

export {
  type ActivityRunOutcome,
  ActivitySummaryDoc,
  type ActivitySummaryState,
} from "./state";

export function createActivitySummaryExtension(options: {
  model: ModelRef;
  classifier?: ModelRef;
  instructions?: string;
}) {
  const tasks = createActivitySummaryTasks(
    options.model,
    options.classifier ?? null,
    options.instructions ?? null,
  );
  return defineExtension({
    name: ACTIVITY_SUMMARY_EXTENSION_NAME,
    tools: [SetSummaryTool],
    tasks: [
      tasks.LaunchSummaryTask,
      tasks.SummarizeRunTask,
      tasks.WriteSummaryTask,
      tasks.ClassifyOutcomeTask,
    ],
    hooks: [
      hook(GenerationTask, {
        afterRun: async (run, api, context) => {
          const first = await api.entry(run.first, context);
          if (first?.kind === ACTIVITY_SUMMARY_REQUEST_KIND) return;
          const entries = await api.entries(
            {
              minEntryId: run.first,
              maxEntryId: run.last,
              order: "descending",
            },
            100,
            undefined,
            context,
          );
          return {
            tasks: [
              hookTask(tasks.LaunchSummaryTask, {
                prompt: buildActivitySummaryPrompt(entries.items),
                runEntryId: run.last,
              }),
            ],
          };
        },
      }),
    ],
  });
}
