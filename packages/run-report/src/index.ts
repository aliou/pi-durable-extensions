import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import {
  type DocumentReader,
  defineExtension,
  GenerationTask,
  hook,
  hookTask,
  type ModelRef,
  type Tx,
} from "@earendil-works/pi-durable";
import { RUN_REPORT_EXTENSION_NAME, RUN_REPORT_REQUEST_KIND } from "./names";
import { buildRunReportPrompt } from "./prompt";
import { LatestRunReportDoc, RunReportDoc, type RunReportState } from "./state";
import { createRunReportTasks } from "./tasks";
import { SetSummaryTool } from "./tool";

export {
  type GenerationState,
  LatestRunReportDoc,
  type LatestRunReportState,
  type RunOutcome,
  RunReportDoc,
  type RunReportState,
} from "./state";

export type RunReportOptions = {
  model: ModelRef;
  classifier?: ModelRef;
  instructions?: string;
};

export type RunReportOptionsResolver = (
  input: { conversationId: ConversationId; tx: Tx },
  context: Context,
) => RunReportOptions | Promise<RunReportOptions>;

export async function snapshotLatestRunReport(
  reader: DocumentReader,
  conversationId: ConversationId,
  context: Context,
): Promise<Readonly<RunReportState> | undefined> {
  const latest = await reader.snapshot(
    LatestRunReportDoc,
    conversationId,
    context,
  );
  if (latest?.runEntryId === undefined || latest.runEntryId === null) {
    return undefined;
  }
  return reader.snapshot(
    RunReportDoc,
    conversationId,
    String(latest.runEntryId),
    context,
  );
}

export function createRunReportExtension(
  resolveOptions: RunReportOptionsResolver,
) {
  const tasks = createRunReportTasks(resolveOptions);
  return defineExtension({
    name: RUN_REPORT_EXTENSION_NAME,
    tools: [SetSummaryTool],
    tasks: [
      tasks.LaunchRunReportTask,
      tasks.GenerateRunReportTask,
      tasks.SummarizeRunTask,
      tasks.ClassifyRunOutcomeTask,
    ],
    hooks: [
      hook(GenerationTask, {
        afterRun: async (run, api, context) => {
          const first = await api.entry(run.first, context);
          if (first?.kind === RUN_REPORT_REQUEST_KIND) return;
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
              hookTask(tasks.LaunchRunReportTask, {
                prompt: buildRunReportPrompt(entries.items),
                runEntryId: run.last,
              }),
            ],
          };
        },
      }),
    ],
  });
}
