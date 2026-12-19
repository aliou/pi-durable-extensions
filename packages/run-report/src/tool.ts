import {
  defineTool,
  type ToolExecutionApi,
  type Tx,
} from "@earendil-works/pi-durable";
import { SUMMARIZE_RUN_TASK_NAME } from "./names";
import { SummaryResultDoc } from "./result";
import { parseRunReportSummary, RunReportSummary } from "./summary";

async function summaryTarget(tx: Tx, api: ToolExecutionApi) {
  const summarizing = await tx.conversation(api.conversationId);
  if (summarizing?.owner === undefined)
    throw new Error("The summarization conversation has no owning task");
  const task = await tx.task(summarizing.owner.taskId);
  if (task?.kind !== SUMMARIZE_RUN_TASK_NAME)
    throw new Error("The summarization conversation has no summary task");
  return task;
}

export const SetSummaryTool = defineTool({
  name: "set_summary",
  description: "Store a concise activity summary for the source run",
  parameters: RunReportSummary,
  deferred: true,
  executionMode: "sequential",
  replay: "safe",
  execute: async (args, api, context) => {
    const summary = parseRunReportSummary(args);
    let stored = false;
    await api.commit(async (tx) => {
      const task = await summaryTarget(tx, api);
      const result = await tx.doc(SummaryResultDoc, task.id);
      if (result.stored) {
        stored = true;
        return;
      }
      result.summary = summary.summary;
      result.stored = true;
      stored = true;
    }, context);
    return {
      output: [
        { type: "text", text: stored ? "Summary stored" : "Summary unchanged" },
      ],
      details: { summary: summary.summary, stored },
      control: { terminate: true },
    };
  },
});
