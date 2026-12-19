import type { Context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import {
  type ConversationId,
  configure,
  defineTask,
  type EntryId,
  type ModelRef,
  type TaskId,
  type TaskOutcome,
  type TaskRuntime,
} from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import type { RunReportOptionsResolver } from "./index";
import {
  CLASSIFY_RUN_OUTCOME_TASK_NAME,
  GENERATE_RUN_REPORT_TASK_NAME,
  LAUNCH_RUN_REPORT_TASK_NAME,
  RUN_REPORT_EXTENSION_NAME,
  RUN_REPORT_REQUEST_KIND,
  SUMMARIZE_RUN_TASK_NAME,
} from "./names";
import {
  RUN_OUTCOME_QUESTION,
  RUN_REPORT_OUTCOME_SYSTEM_PROMPT,
  RUN_REPORT_SUMMARY_SYSTEM_PROMPT,
} from "./prompt";
import { SummaryResultDoc } from "./result";
import {
  LatestRunReportDoc,
  type RunOutcome,
  RunOutcome as RunOutcomeSchema,
  RunReportDoc,
} from "./state";
import { SetSummaryTool } from "./tool";

const COMPLETED = { status: "completed", result: null } as const;
const isRunOutcome = compile(RunOutcomeSchema).check;

type GenerateInput = {
  prompt: string;
  runEntryId: EntryId;
  model: ModelRef;
  classifier: ModelRef | null;
  instructions: string | null;
};

type SummarizeInput = {
  prompt: string;
  runEntryId: EntryId;
  model: ModelRef;
  instructions: string | null;
};
type SummarizeRuntime = TaskRuntime<
  SummarizeInput,
  { phase: "run" },
  string,
  object
>;

type ClassifyInput = {
  prompt: string;
  runEntryId: EntryId;
  model: ModelRef;
  classifier: ModelRef | null;
};

type GenerateState =
  | { phase: "start" }
  | {
      phase: "collect";
      summarizeTaskId: TaskId<string>;
      classifyTaskId: TaskId<RunOutcome>;
    };

function reportKey(runEntryId: EntryId): string {
  return String(runEntryId);
}

async function summarizationConversation(
  runtime: SummarizeRuntime,
  input: SummarizeInput,
  context: Context,
) {
  let id: ConversationId | undefined;
  await runtime.commit(async (tx) => {
    const existing = await tx.scanConversations(
      { ownerTaskId: runtime.taskId },
      1,
    );
    if (existing.items[0] !== undefined) {
      id = existing.items[0].id;
      return;
    }
    const child = await tx.createConversation({
      ownership: { kind: "task", taskId: runtime.taskId },
    });
    await configure(tx, child.id, {
      model: input.model,
      thinkingLevel: "off",
      extensions: [{ name: RUN_REPORT_EXTENSION_NAME }],
      tools: [SetSummaryTool],
      modelTools: [SetSummaryTool],
      instructions: input.instructions ?? RUN_REPORT_SUMMARY_SYSTEM_PROMPT,
      maxTurns: 1,
    });
    id = child.id;
    return undefined;
  }, context);
  return id;
}

export function createRunReportTasks(resolveOptions: RunReportOptionsResolver) {
  const SummarizeRunTask = defineTask<SummarizeInput, { phase: "run" }, string>(
    {
      name: SUMMARIZE_RUN_TASK_NAME,
      version: 1,
      initial: () => ({ phase: "run" }),
      phases: {
        run: async (task, runtime, context) => {
          const id = await summarizationConversation(
            runtime,
            task.input,
            context,
          );
          if (id === undefined)
            throw new Error("Missing summarization conversation");
          const child = await runtime.conversation(id, context);
          if (child === undefined)
            throw new Error("Unavailable summarization conversation");
          const submission = await child.submit(
            {
              type: "input",
              content: task.input.prompt,
              requestId: `run-report:${task.id}`,
              entry: { kind: RUN_REPORT_REQUEST_KIND },
            },
            context,
          );
          const settled = await submission.wait(context);
          const result = await runtime.snapshot(
            SummaryResultDoc,
            runtime.taskId,
            context,
          );
          if (result?.stored && result.summary !== null) {
            const summary = result.summary;
            await runtime.commit(async (tx) => {
              const report = await tx.doc(
                RunReportDoc,
                runtime.conversationId,
                reportKey(task.input.runEntryId),
                task.input.runEntryId,
              );
              if (report.summary.status === "pending") {
                report.summary = {
                  status: "completed",
                  value: {
                    text: summary,
                    generatedAt: new Date().toISOString(),
                  },
                };
              }
              return {
                status: "terminal",
                outcome: { status: "completed", result: summary },
              };
            }, context);
            return;
          }
          const error =
            settled.status === "unanswered"
              ? {
                  message: `Summary generation failed: ${settled.reason}`,
                  detail: settled.detail ?? null,
                }
              : {
                  message: "Summarization run ended without storing a summary",
                };
          await runtime.commit(async (tx) => {
            const report = await tx.doc(
              RunReportDoc,
              runtime.conversationId,
              reportKey(task.input.runEntryId),
              task.input.runEntryId,
            );
            if (report.summary.status === "pending") {
              report.summary = { status: "failed" };
            }
            return { status: "terminal", outcome: { status: "failed", error } };
          }, context);
        },
      },
      abort: async (task, runtime, context) => {
        await runtime.commit(async (tx) => {
          const report = await tx.doc(
            RunReportDoc,
            runtime.conversationId,
            reportKey(task.input.runEntryId),
            task.input.runEntryId,
          );
          if (report.summary.status === "pending") {
            report.summary = { status: "failed" };
          }
          return { status: "terminal", outcome: { status: "aborted" } };
        }, context);
      },
    },
  );

  const ClassifyRunOutcomeTask = defineTask<
    ClassifyInput,
    { phase: "run" },
    RunOutcome
  >({
    name: CLASSIFY_RUN_OUTCOME_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        let outcome: TaskOutcome<RunOutcome>;
        if (task.input.classifier === null) {
          const fallback = runtime.models.getModel(
            task.input.model.provider,
            task.input.model.modelId,
          );
          if (fallback === undefined) {
            outcome = {
              status: "failed",
              error: { message: "The outcome model is unavailable" },
            };
          } else {
            const result = await runtime.models.complete(
              fallback,
              {
                systemPrompt: RUN_REPORT_OUTCOME_SYSTEM_PROMPT,
                messages: [
                  {
                    role: "user",
                    content: task.input.prompt,
                    timestamp: 0,
                  },
                ],
              },
              { signal: runtime.signal },
            );
            const answer = contentText(result.content).trim();
            outcome =
              result.stopReason === "stop" && isRunOutcome(answer)
                ? { status: "completed", result: answer }
                : {
                    status: "failed",
                    error: {
                      message:
                        result.stopReason === "stop"
                          ? "Outcome classification returned an invalid choice"
                          : `Outcome classification failed: ${result.stopReason}`,
                      detail: result.errorMessage ?? null,
                    },
                  };
          }
        } else {
          const classifierModel = runtime.models.getModelOfType(
            "classifier",
            task.input.classifier.provider,
            task.input.classifier.modelId,
          );
          if (classifierModel === undefined) {
            outcome = {
              status: "failed",
              error: { message: "The outcome classifier is unavailable" },
            };
          } else {
            const result = await runtime.models.classify(
              classifierModel,
              {
                state: { run: task.input.prompt },
                questions: { runOutcome: RUN_OUTCOME_QUESTION },
              },
              { signal: runtime.signal },
            );
            const answer = result.answers.runOutcome;
            const choice = answer?.type === "choice" ? answer.choice : null;
            outcome =
              result.stopReason === "stop" &&
              choice !== null &&
              isRunOutcome(choice)
                ? { status: "completed", result: choice }
                : {
                    status: "failed",
                    error: {
                      message:
                        result.stopReason === "stop"
                          ? "Outcome classification returned an invalid choice"
                          : `Outcome classification failed: ${result.stopReason}`,
                      detail: result.errorMessage ?? null,
                    },
                  };
          }
        }
        await runtime.commit(async (tx) => {
          const report = await tx.doc(
            RunReportDoc,
            runtime.conversationId,
            reportKey(task.input.runEntryId),
            task.input.runEntryId,
          );
          if (report.outcome.status === "pending") {
            report.outcome =
              outcome.status === "completed"
                ? { status: "completed", value: outcome.result }
                : { status: "failed" };
          }
          return { status: "terminal", outcome };
        }, context);
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const report = await tx.doc(
          RunReportDoc,
          runtime.conversationId,
          reportKey(task.input.runEntryId),
          task.input.runEntryId,
        );
        if (report.outcome.status === "pending") {
          report.outcome = { status: "failed" };
        }
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

  const GenerateRunReportTask = defineTask<GenerateInput, GenerateState, null>({
    name: GENERATE_RUN_REPORT_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      start: async (task, runtime, context) => {
        await runtime.commit(async (tx) => {
          const summarizeTaskId = await tx.createTask(
            SummarizeRunTask,
            {
              prompt: task.input.prompt,
              runEntryId: task.input.runEntryId,
              model: task.input.model,
              instructions: task.input.instructions,
            },
            { ownership: { kind: "task", taskId: runtime.taskId } },
          );
          const classifyTaskId = await tx.createTask(
            ClassifyRunOutcomeTask,
            {
              prompt: task.input.prompt,
              runEntryId: task.input.runEntryId,
              model: task.input.model,
              classifier: task.input.classifier,
            },
            { ownership: { kind: "task", taskId: runtime.taskId } },
          );
          return {
            status: "waiting",
            checkpoint: { phase: "collect", summarizeTaskId, classifyTaskId },
            on: [summarizeTaskId, classifyTaskId],
            policy: "allSettled",
          };
        }, context);
      },
      collect: async (task, runtime, context) => {
        const [summary, classified] = await runtime.outcomes(
          [
            task.state.checkpoint.summarizeTaskId,
            task.state.checkpoint.classifyTaskId,
          ],
          context,
        );
        await runtime.commit(async (tx) => {
          const report = await tx.doc(
            RunReportDoc,
            runtime.conversationId,
            reportKey(task.input.runEntryId),
            task.input.runEntryId,
          );
          if (
            report.summary.status === "pending" &&
            summary.status !== "completed"
          ) {
            report.summary = { status: "failed" };
          }
          if (
            report.outcome.status === "pending" &&
            classified.status !== "completed"
          ) {
            report.outcome = { status: "failed" };
          }
          return { status: "terminal", outcome: COMPLETED };
        }, context);
      },
    },
    abort: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const report = await tx.doc(
          RunReportDoc,
          runtime.conversationId,
          reportKey(task.input.runEntryId),
          task.input.runEntryId,
        );
        if (report.summary.status === "pending") {
          report.summary = { status: "failed" };
        }
        if (report.outcome.status === "pending") {
          report.outcome = { status: "failed" };
        }
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

  const LaunchRunReportTask = defineTask<
    { prompt: string; runEntryId: EntryId },
    { phase: "launch" },
    null
  >({
    name: LAUNCH_RUN_REPORT_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "launch" }),
    phases: {
      launch: async (task, runtime, context) => {
        const key = reportKey(task.input.runEntryId);
        const existing = await runtime.snapshot(
          RunReportDoc,
          runtime.conversationId,
          key,
          context,
        );
        if (existing !== undefined) {
          await runtime.commit(
            () => ({ status: "terminal", outcome: COMPLETED }),
            context,
          );
          return;
        }
        await runtime.commit(async (tx) => {
          const { model, classifier, instructions } = await resolveOptions(
            { conversationId: runtime.conversationId, tx },
            context,
          );
          await tx.doc(
            RunReportDoc,
            runtime.conversationId,
            key,
            task.input.runEntryId,
          );
          const pointer = await tx.doc(
            LatestRunReportDoc,
            runtime.conversationId,
          );
          if (
            pointer.runEntryId === null ||
            pointer.runEntryId < task.input.runEntryId
          ) {
            pointer.runEntryId = task.input.runEntryId;
          }
          await tx.createTask(
            GenerateRunReportTask,
            {
              prompt: task.input.prompt,
              runEntryId: task.input.runEntryId,
              model,
              classifier: classifier ?? null,
              instructions: instructions ?? null,
            },
            {
              ownership: { kind: "conversation" },
              conversationId: runtime.conversationId,
              background: true,
            },
          );
          return { status: "terminal", outcome: COMPLETED };
        }, context);
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context,
      );
    },
  });

  return {
    LaunchRunReportTask,
    GenerateRunReportTask,
    SummarizeRunTask,
    ClassifyRunOutcomeTask,
  };
}
