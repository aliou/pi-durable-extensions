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
import {
  ACTIVITY_SUMMARY_EXTENSION_NAME,
  ACTIVITY_SUMMARY_REQUEST_KIND,
  CLASSIFY_OUTCOME_TASK_NAME,
  SUMMARIZE_RUN_TASK_NAME,
  WRITE_SUMMARY_TASK_NAME,
} from "./names";
import {
  ACTIVITY_OUTCOME_SYSTEM_PROMPT,
  ACTIVITY_SUMMARY_SYSTEM_PROMPT,
  RUN_OUTCOME_QUESTION,
} from "./prompt";
import { SummaryResultDoc } from "./result";
import {
  type ActivityRunOutcome,
  ActivitySummaryDoc,
  RunOutcome,
} from "./state";
import { SetSummaryTool } from "./tool";

const COMPLETED = { status: "completed", result: null } as const;
const isRunOutcome = compile(RunOutcome).check;

type WriteInput = {
  prompt: string;
  runEntryId: EntryId;
  coordinatorTaskId: TaskId;
  model: ModelRef;
  instructions: string | null;
};
type WriteRuntime = TaskRuntime<WriteInput, { phase: "run" }, string, object>;
type RunInput = {
  prompt: string;
  runEntryId: EntryId;
  model: ModelRef;
  classifier: ModelRef | null;
  instructions: string | null;
};
type RunState =
  | { phase: "start" }
  | {
      phase: "collect";
      writeTaskId: TaskId<string>;
      classifyTaskId: TaskId<ActivityRunOutcome>;
    };

async function summarizationConversation(
  runtime: WriteRuntime,
  input: WriteInput,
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
      extensions: [{ name: ACTIVITY_SUMMARY_EXTENSION_NAME }],
      tools: [SetSummaryTool],
      modelTools: [SetSummaryTool],
      instructions: input.instructions ?? ACTIVITY_SUMMARY_SYSTEM_PROMPT,
      maxTurns: 1,
    });
    id = child.id;
    return undefined;
  }, context);
  return id;
}

export function createActivitySummaryTasks(
  model: ModelRef,
  classifier: ModelRef | null,
  instructions: string | null,
) {
  const WriteSummaryTask = defineTask<WriteInput, { phase: "run" }, string>({
    name: WRITE_SUMMARY_TASK_NAME,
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
            requestId: `activity-summary:${task.id}`,
            entry: { kind: ACTIVITY_SUMMARY_REQUEST_KIND },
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
            const state = await tx.doc(
              ActivitySummaryDoc,
              runtime.conversationId,
            );
            if (
              state.activeTaskId === task.input.coordinatorTaskId &&
              (state.latest === null ||
                state.latest.runEntryId <= task.input.runEntryId)
            ) {
              state.latest = {
                summary,
                runOutcome: null,
                at: new Date().toISOString(),
                runEntryId: task.input.runEntryId,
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
            : { message: "Summarization run ended without storing a summary" };
        await runtime.commit(
          () => ({ status: "terminal", outcome: { status: "failed", error } }),
          context,
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context,
      );
    },
  });

  const ClassifyOutcomeTask = defineTask<
    { prompt: string; model: ModelRef; classifier: ModelRef | null },
    { phase: "run" },
    ActivityRunOutcome
  >({
    name: CLASSIFY_OUTCOME_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "run" }),
    phases: {
      run: async (task, runtime, context) => {
        let outcome: TaskOutcome<ActivityRunOutcome>;
        if (task.input.classifier === null) {
          const model = runtime.models.getModel(
            task.input.model.provider,
            task.input.model.modelId,
          );
          if (model === undefined) {
            outcome = {
              status: "failed",
              error: { message: "The outcome model is unavailable" },
            };
          } else {
            const result = await runtime.models.complete(
              model,
              {
                systemPrompt: ACTIVITY_OUTCOME_SYSTEM_PROMPT,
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
          const model = runtime.models.getModelOfType(
            "classifier",
            task.input.classifier.provider,
            task.input.classifier.modelId,
          );
          if (model === undefined) {
            outcome = {
              status: "failed",
              error: { message: "The outcome classifier is unavailable" },
            };
          } else {
            const result = await runtime.models.classify(
              model,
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
        await runtime.commit(() => ({ status: "terminal", outcome }), context);
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context,
      );
    },
  });

  const SummarizeRunTask = defineTask<RunInput, RunState, null>({
    name: SUMMARIZE_RUN_TASK_NAME,
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      start: async (task, runtime, context) => {
        await runtime.commit(async (tx) => {
          const writeTaskId = await tx.createTask(
            WriteSummaryTask,
            {
              prompt: task.input.prompt,
              runEntryId: task.input.runEntryId,
              coordinatorTaskId: runtime.taskId,
              model: task.input.model,
              instructions: task.input.instructions,
            },
            { ownership: { kind: "task", taskId: runtime.taskId } },
          );
          const classifyTaskId = await tx.createTask(
            ClassifyOutcomeTask,
            {
              prompt: task.input.prompt,
              model: task.input.model,
              classifier: task.input.classifier,
            },
            { ownership: { kind: "task", taskId: runtime.taskId } },
          );
          return {
            status: "waiting",
            checkpoint: { phase: "collect", writeTaskId, classifyTaskId },
            on: [writeTaskId, classifyTaskId],
            policy: "allSettled",
          };
        }, context);
      },
      collect: async (task, runtime, context) => {
        const [write] = await runtime.outcomes(
          [task.state.checkpoint.writeTaskId],
          context,
        );
        const [classified] = await runtime.outcomes(
          [task.state.checkpoint.classifyTaskId],
          context,
        );
        let outcome: TaskOutcome<null> = COMPLETED;
        if (write.status !== "completed") {
          outcome = {
            status: "failed",
            error: { message: "Summary generation failed" },
          };
        } else if (classified.status !== "completed") {
          outcome = {
            status: "failed",
            error: { message: "Outcome classification failed" },
          };
        }
        await runtime.commit(async (tx) => {
          const state = await tx.doc(
            ActivitySummaryDoc,
            runtime.conversationId,
          );
          if (state.activeTaskId === runtime.taskId) {
            if (
              write.status === "completed" &&
              classified.status === "completed" &&
              state.latest?.runEntryId === task.input.runEntryId
            ) {
              state.latest.runOutcome = classified.result;
            }
            state.activeTaskId = null;
            state.activeRunEntryId = null;
          }
          return { status: "terminal", outcome };
        }, context);
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const state = await tx.doc(ActivitySummaryDoc, runtime.conversationId);
        if (state.activeTaskId === runtime.taskId) {
          state.activeTaskId = null;
          state.activeRunEntryId = null;
        }
        return { status: "terminal", outcome: { status: "aborted" } };
      }, context);
    },
  });

  const LaunchSummaryTask = defineTask<
    { prompt: string; runEntryId: EntryId },
    { phase: "launch" },
    null
  >({
    name: "activity-summary.launch",
    version: 1,
    initial: () => ({ phase: "launch" }),
    phases: {
      launch: async (task, runtime, context) => {
        await runtime.commit(async (tx) => {
          const state = await tx.doc(
            ActivitySummaryDoc,
            runtime.conversationId,
          );
          const currentRunEntryId =
            state.activeRunEntryId ?? state.latest?.runEntryId ?? null;
          if (
            currentRunEntryId !== null &&
            currentRunEntryId >= task.input.runEntryId
          ) {
            return { status: "terminal", outcome: COMPLETED };
          }
          state.activeTaskId = await tx.createTask(
            SummarizeRunTask,
            { ...task.input, model, classifier, instructions },
            {
              ownership: { kind: "conversation" },
              conversationId: runtime.conversationId,
              background: true,
            },
          );
          state.activeRunEntryId = task.input.runEntryId;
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
    LaunchSummaryTask,
    SummarizeRunTask,
    WriteSummaryTask,
    ClassifyOutcomeTask,
  };
}
